"use strict";

const Module = require("module");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "../..");
const LOADER_GUARD_MARK = Symbol("fcaRuntimeLoaderGuard");
const DECODE_GUARD_MARK = Symbol("fcaDecodeClientPayloadGuard");
const MQTT_GUARD_MARK = Symbol("fcaMqttProtoGuard");
const MQTT_LISTENER_MARK = Symbol("fcaMqttSafeListener");

const DECODE_TARGET_PATHS = new Set([
  path.resolve(ROOT_DIR, "includes/f/node_modules/fca-unofficial/src/utils/base-parts/parsing.js"),
  path.resolve(ROOT_DIR, "includes/f/node_modules/fca-unofficial/src/utils/parsing.js"),
  path.resolve(ROOT_DIR, "includes/f/node_modules/fca-unofficial/src/utils/index.js"),
  path.resolve(ROOT_DIR, "includes/f/node_modules/fca-unofficial/src/utils.js"),
  path.resolve(ROOT_DIR, "includes/f/utils.js"),
]);

const MQTT_TARGET_PATHS = new Set([
  path.resolve(ROOT_DIR, "includes/f/node_modules/fca-unofficial/node_modules/mqtt/mqtt.js"),
  path.resolve(ROOT_DIR, "includes/f/node_modules/mqtt/mqtt.js"),
]);

const safeListenerMap = new WeakMap();

/**
 * Ensures message objects inside deltaMessageReply always carry array fields
 * so FCA parseDelta never throws TypeError on `.attachments.map(...)`.
 * @param {Record<string, any> | null | undefined} msg
 */
function normalizeReplyMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (!Array.isArray(msg.attachments)) msg.attachments = [];
  if (!Array.isArray(msg.participants)) msg.participants = [];
}

/**
 * Normalizes decoded ClientPayload deltas returned by FCA utils.decodeClientPayload.
 * @param {any} decoded
 * @returns {any}
 */
function normalizeClientPayload(decoded) {
  if (!decoded || typeof decoded !== "object" || !Array.isArray(decoded.deltas)) {
    return decoded;
  }
  for (const delta of decoded.deltas) {
    if (!delta || typeof delta !== "object") continue;
    const reply = delta.deltaMessageReply;
    if (!reply || typeof reply !== "object") continue;
    normalizeReplyMessage(reply.message);
    normalizeReplyMessage(reply.repliedToMessage);
  }
  return decoded;
}

/**
 * Wraps `decodeClientPayload` on a loaded FCA utils/parsing module export object.
 * @param {any} modExports
 */
function patchDecodeClientPayload(modExports) {
  if (!modExports || typeof modExports.decodeClientPayload !== "function") return;
  if (modExports.decodeClientPayload[DECODE_GUARD_MARK]) return;

  const origDecode = modExports.decodeClientPayload;
  function safeDecodeClientPayload() {
    const decoded = origDecode.apply(this, arguments);
    return normalizeClientPayload(decoded);
  }
  safeDecodeClientPayload[DECODE_GUARD_MARK] = true;
  modExports.decodeClientPayload = safeDecodeClientPayload;
}

/**
 * Wraps an MQTT `'message'` listener so synchronous parse crashes cannot terminate the Worker/Master.
 * Preserves `.listener` metadata for Node EventEmitter `.removeListener` compatibility.
 * @param {Function} listener
 * @returns {Function}
 */
function toSafeMessageListener(listener) {
  if (typeof listener !== "function") return listener;
  if (listener[MQTT_LISTENER_MARK]) return listener;

  let safeFn = safeListenerMap.get(listener);
  if (safeFn) return safeFn;

  safeFn = function safeMqttMessageListener(topic) {
    try {
      return listener.apply(this, arguments);
    } catch (err) {
      const detail = err instanceof Error ? (err.stack || err.message) : String(err);
      console.error(`[⚠️ FCA-MQTT-GUARD] Blocked uncaught parse error on topic "${topic}":`, detail);
    }
  };
  safeFn.listener = listener;
  safeFn[MQTT_LISTENER_MARK] = true;
  safeListenerMap.set(listener, safeFn);
  return safeFn;
}

function wrapListenerRegistration(origMethod, allowOnceWrapper) {
  return function guardedRegisterListener(eventName, listener) {
    // EventEmitter.prototype.once delegates via `this.on(type, onceWrapper)` where `onceWrapper.listener`
    // already holds the wrapped function when registered through our `guardedOnce`.
    const isAlreadyWrappedOnce = !allowOnceWrapper && listener && listener.listener && listener.listener[MQTT_LISTENER_MARK];
    if (eventName === "message" && typeof listener === "function" && !isAlreadyWrappedOnce) {
      const args = Array.prototype.slice.call(arguments);
      args[1] = toSafeMessageListener(listener);
      return origMethod.apply(this, args);
    }
    return origMethod.apply(this, arguments);
  };
}

function wrapRemoveListener(origMethod) {
  return function guardedRemoveListener(eventName, listener) {
    if (eventName === "message" && typeof listener === "function") {
      const mapped = safeListenerMap.get(listener);
      if (mapped) {
        const args = Array.prototype.slice.call(arguments);
        args[1] = mapped;
        return origMethod.apply(this, args);
      }
    }
    return origMethod.apply(this, arguments);
  };
}

/**
 * Patches an MqttClient constructor's prototype to guard `'message'` listeners.
 * @param {Function | undefined} MqttClient
 */
function patchMqttClientProto(MqttClient) {
  const proto = MqttClient && MqttClient.prototype;
  if (!proto || proto[MQTT_GUARD_MARK]) return;

  proto.addListener = wrapListenerRegistration(proto.addListener, false);
  proto.on = proto.addListener;
  proto.prependListener = wrapListenerRegistration(proto.prependListener, false);
  proto.once = wrapListenerRegistration(proto.once, true);
  proto.prependOnceListener = wrapListenerRegistration(proto.prependOnceListener, true);
  proto.removeListener = wrapRemoveListener(proto.removeListener);
  proto.off = proto.removeListener;
  proto[MQTT_GUARD_MARK] = true;
}

/**
 * Patches exported `Client` / `MqttClient` constructors from an `mqtt` module.
 * @param {any} modExports
 */
function patchMqttExports(modExports) {
  if (!modExports || typeof modExports !== "object") return;
  patchMqttClientProto(modExports.Client);
  patchMqttClientProto(modExports.MqttClient);
}

function applyGuardForPath(resolvedPath, modExports) {
  if (DECODE_TARGET_PATHS.has(resolvedPath)) {
    patchDecodeClientPayload(modExports);
  }
  if (MQTT_TARGET_PATHS.has(resolvedPath)) {
    patchMqttExports(modExports);
  }
}

function shouldInspectRequest(request) {
  if (typeof request !== "string") return false;
  return request.includes("mqtt") || request.includes("utils") || request.includes("parsing");
}

/**
 * Installs runtime guards on FCA's `decodeClientPayload` and `mqtt` client `'message'`
 * handlers without modifying any read-only files under `includes/f`.
 */
function installFcaRuntimeGuard() {
  for (const cachedPath of Object.keys(require.cache)) {
    const cachedMod = require.cache[cachedPath];
    if (cachedMod) {
      applyGuardForPath(cachedPath, cachedMod.exports);
    }
  }

  if (Module._load[LOADER_GUARD_MARK]) return;

  const origLoad = Module._load;
  function guardedModuleLoad(request, parent, isMain) {
    const exported = origLoad.apply(this, arguments);
    if (shouldInspectRequest(request)) {
      try {
        const resolved = Module._resolveFilename(request, parent, isMain);
        applyGuardForPath(resolved, exported);
      } catch (_) {
        // Ignore resolution failures; origLoad would already handle/throw if invalid.
      }
    }
    return exported;
  }
  guardedModuleLoad[LOADER_GUARD_MARK] = true;
  Module._load = guardedModuleLoad;
}

module.exports = {
  installFcaRuntimeGuard,
  normalizeClientPayload,
};
