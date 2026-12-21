/* eslint-disable linebreak-style */
'use strict';

const path = require('path');
const utils = require('../utils');
const BOT_ROOT = path.resolve(__dirname, '../../..');
const { DEFAULT_LINUX_CHROME_UA } = require(path.resolve(BOT_ROOT, 'src/utils/deviceVault'));
const log = require('npmlog');
const mqtt = require('mqtt');
const WebSocket = require('ws');
const HttpsProxyAgent = require('https-proxy-agent');
const EventEmitter = require('events');
const Duplexify = require('duplexify');
const {
  Transform
} = require('stream');
var identity = function() {};
var form = {};
var getSeqID = function() {};
global.Fca.Data.MsgCount = new Map();
global.Fca.Data.event = new Map();

const topics = ['/ls_req', '/ls_resp', '/legacy_web', '/webrtc', '/rtc_multi', '/onevc', '/br_sr', '/sr_res', '/t_ms', '/thread_typing', '/orca_typing_notifications', '/notify_disconnect', '/orca_presence', '/inbox', '/mercury', '/messaging_events', '/orca_message_notifications', '/pp', '/webrtc_response'];

let WebSocket_Global;

function buildProxy() {
  const Proxy = new Transform({
    objectMode: false,
    transform(chunk, enc, next) {
      if (WebSocket_Global.readyState !== WebSocket_Global.OPEN) {
        return next();
      }

      let data;
      if (typeof chunk === 'string') {
        data = Buffer.from(chunk, 'utf8');
      } else {
        data = chunk;
      }

      WebSocket_Global.send(data);
      next();
    },
    flush(done) {
      WebSocket_Global.close();
      done();
    },
    writev(chunks, cb) {
      const buffers = chunks.map(({ chunk }) => {
        if (typeof chunk === 'string') {
          return Buffer.from(chunk, 'utf8');
        }
        return chunk;
      });
      this._write(Buffer.concat(buffers), 'binary', cb);
    },
  });
  return Proxy;
}

function buildStream(options, WebSocket, Proxy) {
  const Stream = Duplexify(undefined, undefined, options);
  Stream.socket = WebSocket;

  WebSocket.onclose = () => {
    Stream.end();
    Stream.destroy();
  };

  WebSocket.onerror = (err) => {
    Stream.destroy(err);
  };

  WebSocket.onmessage = (event) => {
    const data = event.data instanceof ArrayBuffer ? Buffer.from(event.data) : Buffer.from(event.data, 'utf8');
    Stream.push(data);
  };

  WebSocket.onopen = () => {
    Stream.setReadable(Proxy);
    Stream.setWritable(Proxy);
    Stream.emit('connect');
  };

  WebSocket_Global = WebSocket;
  Proxy.on('close', () => WebSocket.close());

  return Stream;
}

function listenMqtt(defaultFuncs, api, ctx, globalCallback) {
  const chatOn = ctx.globalOptions.online;
  const foreground = false;

  const sessionID = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER) + 1;
  const GUID = (ctx.globalOptions && typeof ctx.globalOptions.mqttGuid === 'string' && ctx.globalOptions.mqttGuid.trim())
    ? ctx.globalOptions.mqttGuid.trim()
    : utils.getGUID();
  const username = {
    u: ctx.userID,
    s: sessionID,
    chat_on: chatOn,
    fg: foreground,
    d: GUID,
    ct: 'websocket',
    aid: '219994525426954',
    aids: null,
    mqtt_sid: '',
    cp: 3,
    ecp: 10,
    st: [],
    pm: [],
    dc: '',
    no_auto_fg: true,
    gas: null,
    pack: [],
    p: null,
    php_override: ""
  };

  const cookies = ctx.jar.getCookies('https://www.facebook.com').join('; ');

  let host;
  if (ctx.mqttEndpoint) {
    host = `${ctx.mqttEndpoint}&sid=${sessionID}&cid=${GUID}`;
  } else if (ctx.region) {
    host = `wss://edge-chat.facebook.com/chat?region=${ctx.region.toLowerCase()}&sid=${sessionID}&cid=${GUID}`;
  } else {
    host = `wss://edge-chat.facebook.com/chat?sid=${sessionID}&cid=${GUID}`;
  }

  const options = {
    clientId: 'mqttwsclient',
    protocolId: 'MQIsdp',
    protocolVersion: 3,
    username: JSON.stringify(username),
    clean: true,
    wsOptions: {
      headers: {
        Cookie: cookies,
        Origin: 'https://www.facebook.com',
        'User-Agent': ctx.globalOptions.userAgent || DEFAULT_LINUX_CHROME_UA,
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
        Referer: 'https://www.facebook.com/',
        Host: new URL(host).hostname,
      },
      origin: 'https://www.facebook.com',
      protocolVersion: 13,
      binaryType: 'arraybuffer',
    },
    keepalive: 60,
    reschedulePings: true,
    reconnectPeriod: 3,
  };

  if (ctx.globalOptions.proxy !== undefined) {
    const agent = new HttpsProxyAgent(ctx.globalOptions.proxy);
    options.wsOptions.agent = agent;
  }

  ctx.mqttClient = new mqtt.Client(() => buildStream(options, new WebSocket(host, options.wsOptions), buildProxy()), options);
  global.mqttClient = ctx.mqttClient;

  global.mqttClient.on('error', (err) => {
    log.error('listenMqtt', err);
    try { global.mqttClient.end(true); } catch (_) {}

    setTimeout(() => {
      if (typeof getSeqID === 'function') {
        getSeqID();
      }
    }, 3000);
  });

  global.mqttClient.on('connect', () => {
    if (!global.Fca.Data.Setup || global.Fca.Data.Setup === undefined) {
      if (global.Fca.Require.FastConfig.RestartMQTT_Minutes !== 0 && global.Fca.Data.StopListening !== true) {
        global.Fca.Data.Setup = true;
        setTimeout(() => {
          global.Fca.Require.logger.Warning('Closing MQTT Client...');
          ctx.mqttClient.end();
          global.Fca.Require.logger.Warning('Reconnecting MQTT Client...');
          global.Fca.Data.Setup = false;
          getSeqID();
        }, Number(global.Fca.Require.FastConfig.RestartMQTT_Minutes) * 60 * 1000);
      }
    }

    if (process.env.OnStatus === undefined) {
      global.Fca.Require.logger.Normal('Bạn Đang Sài Phiên Bản: Premium Access');

      if (Number(global.Fca.Require.FastConfig.AutoRestartMinutes) === 0) {
        // something
      } else if (Number(global.Fca.Require.FastConfig.AutoRestartMinutes) < 10) {
        log.warn('AutoRestartMinutes', 'The number of minutes to automatically restart must be more than 10 minutes');
      } else if (Number(global.Fca.Require.FastConfig.AutoRestartMinutes) < 0) {
        log.warn('AutoRestartMinutes', 'Invalid auto-restart minutes!');
      } else {
        global.Fca.Require.logger.Normal(global.Fca.getText(global.Fca.Require.Language.Src.AutoRestart, global.Fca.Require.FastConfig.AutoRestartMinutes));
        global.Fca.Require.logger.Normal(`Auto Restart MQTT Client After: ${global.Fca.Require.FastConfig.RestartMQTT_Minutes} Minutes`);
        setTimeout(() => {
          global.Fca.Require.logger.Normal(global.Fca.Require.Language.Src.OnRestart);
          process.exit(1);
        }, Number(global.Fca.Require.FastConfig.AutoRestartMinutes) * 60000);
      }
      if (global.Fca.Require.FastConfig.BroadCast === true) {
        require('../broadcast').startBroadcasting();
      }
      const MemoryManager = require('../Extra/Src/Release_Memory');

      const SettingMemoryManager = {
        warningThreshold: 0.7,
        releaseThreshold: 0.8,
        maxThreshold: 0.9,
        interval: 60 * 1000,
        logLevel: 'warn',
        logFile: path.resolve(BOT_ROOT, 'Horizon_Database', 'memory.log'),
        smartReleaseEnabled: true,
        allowLog: (global.Fca.Require.FastConfig.AntiStuckAndMemoryLeak.LogFile.Use || false)
      };

      const memoryManager = new MemoryManager(SettingMemoryManager);

      memoryManager.autoStart(60 * 60 * 1000);

      if (global.Fca.Require.FastConfig.AntiStuckAndMemoryLeak.AutoRestart.Use) {
        memoryManager.onMaxMemory(function() {
          global.Fca.Require.logger.Warning('Memory Usage >= 90% - Auto Restart Avoid Crash');
          process.exit(1);
        });
      }
      process.env.OnStatus = true;
    }

    topics.forEach((topicsub) => global.mqttClient.subscribe(topicsub));


    let topic;
    const queue = {
      sync_api_version: 11,
      max_deltas_able_to_process: 100,
      delta_batch_size: 500,
      encoding: 'JSON',
      entity_fbid: ctx.userID,
    };

    topic = "/messenger_sync_create_queue";
    queue.initial_titan_sequence_id = ctx.lastSeqId;
    queue.device_params = null;

    global.mqttClient.publish(topic, JSON.stringify(queue), {
      qos: 1,
      retain: false
    });

    var rTimeout = setTimeout(function() {
      global.mqttClient.end();
      getSeqID();
    }, 3000);

    ctx.tmsWait = function() {
      clearTimeout(rTimeout);
      ctx.globalOptions.emitReady ? globalCallback({
        type: "ready",
        error: null
      }) : '';
      delete ctx.tmsWait;
    };
  });

  const HandleMessage = function(topic, message, _packet) {
    const jsonMessage = JSON.parse(message.toString());
    if (topic === "/t_ms") {
      if (ctx.tmsWait && typeof ctx.tmsWait == "function") ctx.tmsWait();

      if (jsonMessage.firstDeltaSeqId && jsonMessage.syncToken) {
        ctx.lastSeqId = jsonMessage.firstDeltaSeqId;
        ctx.syncToken = jsonMessage.syncToken;
      }

      if (jsonMessage.lastIssuedSeqId) ctx.lastSeqId = parseInt(jsonMessage.lastIssuedSeqId);
      //If it contains more than 1 delta
      for (var i in jsonMessage.deltas) {
        var delta = jsonMessage.deltas[i];
        parseDelta(defaultFuncs, api, ctx, globalCallback, {
          "delta": delta
        });
      }
    } else if (topic === "/ls_resp") {
      const payload = JSON.parse(jsonMessage.payload); //'{"name":null,"step":[1,[1,[4,0,1,[5,"taskExists",[19,"415"]]],[23,[2,0],[1,[5,"replaceOptimsiticMessage","7192532113093667880","mid.$gABfX5li9LA6VdUymnWPRAdlkiawo"]]]],[1,[4,0,1,[5,"taskExists",[19,"415"]]],[23,[2,0],[1,[5,"mailboxTaskCompletionApiOnTaskCompletion",[19,"415"],true]]]],[1,[4,0,1,[5,"taskExists",[19,"415"]]],[23,[2,0],[1,[5,"removeTask",[19,"415"],[9]]]]]]}'
      const request_ID = jsonMessage.request_id;

      if (ctx.callback_Task[request_ID] != undefined && ctx.callback_Task[request_ID].type != undefined) {
        const {
          callback,
          type
        } = ctx.callback_Task[request_ID];
        delete ctx.callback_Task[request_ID];
        
        let apiError = null;
        if (payload && payload.step) {
          apiError = findRemoveTaskError(payload.step);
        }

        const Data = new getRespData(type, payload);
        if (!callback) {
          return;
        }
        if (apiError) {
          callback({ error: apiError, errorCode: apiError }, null);
        } else if (!Data) {
          callback("Something went wrong 🐳", null);
        } else {
          callback(null, Data);
        }
      }
    } else if (topic === "/thread_typing" || topic === "/orca_typing_notifications") {
      var typ = {
        type: "typ",
        isTyping: !!jsonMessage.state,
        from: jsonMessage.sender_fbid.toString(),
        threadID: utils.formatID((jsonMessage.thread || jsonMessage.sender_fbid).toString())
      };
      (function() {
        globalCallback(null, typ);
      })();
    } else if (topic === "/orca_presence") {
      if (!ctx.globalOptions.updatePresence) {
        for (var i in jsonMessage.list) {
          var data = jsonMessage.list[i];
          var userID = data["u"];

          var presence = {
            type: "presence",
            userID: userID.toString(),
            //Convert to ms
            timestamp: data["l"] * 1000,
            statuses: data["p"]
          };
          (function() {
            globalCallback(null, presence);
          })();
        }
      }
    }

  };

  global.mqttClient.on('message', HandleMessage);

  process.on('SIGINT', () => {
    LogUptime();
    process.kill(process.pid);
  });

  process.on('exit', LogUptime);


}

function getRespData(Type, payload) {
  try {
    switch (Type) {
      case "sendMqttMessage": {
        return {
          type: Type,
          threadID: payload.step?.[1]?.[2]?.[2]?.[1]?.[2] || null,
          messageID: payload.step?.[1]?.[2]?.[2]?.[1]?.[3] || null,
          payload: payload.step?.[1]?.[2] || payload
        };
      }
      case "shareContact": {
        return {
          type: Type,
          threadID: payload.step?.[1]?.[2]?.[2]?.[1]?.[2] || null,
          messageID: payload.step?.[1]?.[2]?.[2]?.[1]?.[3] || null,
          payload: payload.step?.[1]?.[2] || payload
        };
      }
      default: {
        return {
          Data: payload.step?.[1]?.[2]?.[2]?.[1] || null,
          type: Type,
          payload: payload.step?.[1]?.[2] || payload
        };
      }
    }
  } catch (e) {
    return {
      type: Type,
      payload: payload
    };
  }
}
function findRemoveTaskError(step) {
  if (!Array.isArray(step)) return null;
  if (step[0] === 5 && step[1] === "removeTask" && Array.isArray(step[2]) && Array.isArray(step[3])) {
    if (step[3].length === 1 && step[3][0] === 9) {
      return null;
    }
    return step[3][1] || "Unknown LightSpeed Error";
  }
  for (let i = 0; i < step.length; i++) {
    if (Array.isArray(step[i])) {
      const err = findRemoveTaskError(step[i]);
      if (err) return err;
    }
  }
  return null;
}


function LogUptime() {
  const uptime = process.uptime();
  const {
    join
  } = require('path');
  const filePath = join(__dirname, '../CountTime.json');

  let time1;
  if (global.Fca.Require.fs.existsSync(filePath)) {
    time1 = Number(global.Fca.Require.fs.readFileSync(filePath, 'utf8')) || 0;
  } else {
    time1 = 0;
  }

  global.Fca.Require.fs.writeFileSync(filePath, String(Number(uptime) + time1), 'utf8');
}

if (global.Fca.Require.FastConfig.AntiGetInfo.AntiGetThreadInfo) {
    setInterval(() => {
        try {
            const { updateMessageCount, getData, hasData } = require('../Extra/ExtraGetThread');
            const Data = global.Fca.Data.MsgCount;
            const Arr = Array.from(Data.keys());
            for (let i of Arr) {
                const Count = parseInt(Data.get(i));
                if (hasData(i)) {
                    let x = getData(i);
                if (!x) {
                  Data.delete(i);
                  continue;
                }
                if (typeof x.messageCount !== 'number') x.messageCount = 0;
                    x.messageCount += Count;
                    updateMessageCount(i, x);
                    Data.delete(i);
                }
            }
            
        } catch (e) {
            console.log(e);
        }
    }, 30 * 1000);
}

function formatForcedFetchUserMessage(fetchData, tid) {
  const tidStr = String(tid || '');
  const senderRaw = fetchData && fetchData.message_sender && fetchData.message_sender.id
    ? String(fetchData.message_sender.id)
    : '';
  const messageText = fetchData && fetchData.message && typeof fetchData.message.text === 'string'
    ? fetchData.message.text
    : '';

  const mobj = {};
  if (fetchData && fetchData.message && Array.isArray(fetchData.message.ranges)) {
    for (const range of fetchData.message.ranges) {
      if (range && range.entity && range.entity.id) {
        mobj[range.entity.id] = messageText.substr(range.offset, range.length);
      }
    }
  }

  const tags = Array.isArray(fetchData && fetchData.tags_list)
    ? fetchData.tags_list.map((t) => String(t || '').toLowerCase())
    : [];
  const isRavenViewOnce = tags.some((t) => t.startsWith('raven:'));

  const ext = (fetchData && fetchData.extensible_attachment) || null;
  const story = (ext && ext.story_attachment) || null;
  const rawTitle = story && story.title_with_entities ? story.title_with_entities.text || null : null;
  const rawDesc = story && story.description ? story.description.text || null : null;
  const rawUrl = story ? story.url || null : null;
  const media = story ? story.media || null : null;
  const rawCombined = `${rawTitle || ''} ${rawDesc || ''}`;
  const isUnsupportedPlaceholder = Boolean(
    !rawUrl &&
    !media &&
    /không hiển thị|không được hỗ trợ|not supported|attachment unavailable|message unavailable/i.test(rawCombined)
  );

  const attachments = [];
  let summary = '';

  if (isRavenViewOnce) {
    summary = 'Đã gửi ảnh/video xem 1 lần';
    attachments.push({
      type: 'view_once',
      ID: (ext && ext.legacy_attachment_id) || null,
      url: rawUrl,
      title: 'Ảnh/Video xem 1 lần',
      description: summary,
      source: (story && story.source) || null,
      image: media && media.image ? media.image.uri : undefined,
      width: media && media.image ? media.image.width : undefined,
      height: media && media.image ? media.image.height : undefined,
      playable: Boolean(media && media.is_playable),
      duration: (media && media.playable_duration_in_ms) || 0,
      subattachments: (story && story.subattachments) || [],
      properties: (story && story.properties) || [],
      isViewOnce: true,
    });
  } else if (story && isUnsupportedPlaceholder) {
    summary = 'Đã gửi thẻ tin nhắn mobile (không hiển thị trên web)';
    attachments.push({
      type: 'unsupported_xma',
      ID: (ext && ext.legacy_attachment_id) || null,
      url: null,
      title: 'Thẻ tin nhắn mobile',
      description: summary,
      source: story.source || null,
      image: undefined,
      width: undefined,
      height: undefined,
      playable: false,
      duration: 0,
      subattachments: story.subattachments || [],
      properties: story.properties || [],
      isUnsupported: true,
    });
  } else if (story) {
    summary = rawTitle ? `Đã gửi chia sẻ: ${rawTitle}` : 'Đã gửi liên kết/chia sẻ';
    attachments.push({
      type: 'share',
      ID: (ext && ext.legacy_attachment_id) || null,
      url: rawUrl,
      title: rawTitle,
      description: rawDesc,
      source: story.source || null,
      image: media && media.image ? media.image.uri : undefined,
      width: media && media.image ? media.image.width : undefined,
      height: media && media.image ? media.image.height : undefined,
      playable: Boolean(media && media.is_playable),
      duration: (media && media.playable_duration_in_ms) || 0,
      subattachments: story.subattachments || [],
      properties: story.properties || [],
    });
  } else if (Array.isArray(fetchData && fetchData.blob_attachments) && fetchData.blob_attachments.length > 0) {
    for (const blob of fetchData.blob_attachments) {
      if (!blob || typeof blob !== 'object') continue;
      try {
        attachments.push(utils._formatAttachment(blob));
      } catch (_) {
        attachments.push({
          type: blob.__typename || 'file',
          ID: blob.legacy_attachment_id || null,
          url: (blob.large_preview && blob.large_preview.uri) || (blob.preview && blob.preview.uri) || null,
        });
      }
    }
    summary = `Đã gửi ${attachments.length} tệp đính kèm`;
  } else if (fetchData && fetchData.sticker) {
    attachments.push({
      type: 'sticker',
      ID: fetchData.sticker.id || null,
      url: fetchData.sticker.url || null,
    });
    summary = 'Đã gửi nhãn dán (sticker)';
  } else {
    summary = messageText ? `Đã gửi tin nhắn: ${messageText.slice(0, 80)}` : 'Đã gửi tin nhắn (ForcedFetch)';
  }

  const event = {
    type: 'message',
    senderID: utils.formatID(senderRaw),
    body: messageText,
    threadID: utils.formatID(tidStr),
    messageID: fetchData ? fetchData.message_id : undefined,
    attachments,
    mentions: mobj,
    timestamp: parseInt(fetchData && fetchData.timestamp_precise, 10) || Date.now(),
    isGroup: senderRaw !== tidStr,
    forcedFetchSummary: summary,
  };

  return { event, summary };
}

function parseDelta(defaultFuncs, api, ctx, globalCallback, {
  delta
}) {
  if (delta.class === 'NewMessage') {
    if (ctx.globalOptions.pageID && ctx.globalOptions.pageID !== delta.queue) return;

    function dispatchFormattedMessage() {
      let fmtMsg;
      try {
        fmtMsg = utils.formatDeltaMessage(delta);
      } catch (err) {
        return log.error('Lỗi Nhẹ', err);
      }
      
      if (fmtMsg) {
          const isGroup = fmtMsg.isGroup;
          const threadID = fmtMsg.threadID;
          const messageID = fmtMsg.messageID;
          
          global.Fca.Data.event.set("Data", {
              isGroup,
              threadID,
              messageID
          });

          if (global.Fca.Require.FastConfig.AntiGetInfo.AntiGetThreadInfo) {
              global.Fca.Data.MsgCount.set(fmtMsg.threadID, ((global.Fca.Data.MsgCount.get(fmtMsg.threadID)) + 1 || 1));
          }    

        if (ctx.globalOptions.autoMarkDelivery) {
          markDelivery(ctx, api, fmtMsg.threadID, fmtMsg.messageID);
        }

        if (!ctx.globalOptions.selfListen && fmtMsg.senderID === ctx.userID) return;
        globalCallback(null, fmtMsg);
      }
    }

    if (!delta.attachments || !Array.isArray(delta.attachments) || delta.attachments.length === 0) {
      dispatchFormattedMessage();
    } else {
      var photoPromises = delta.attachments.map(function(att) {
        if (att && att.mercury && att.mercury.attach_type === 'photo' && att.fbid) {
          return new Promise(function(resolve) {
            api.resolvePhotoUrl(att.fbid, function(err, url) {
              if (!err && url && att.mercury.metadata) {
                att.mercury.metadata.url = url;
              }
              resolve();
            });
          });
        }
        return Promise.resolve();
      });

      Promise.all(photoPromises).then(function() {
        dispatchFormattedMessage();
      }).catch(function(err) {
        dispatchFormattedMessage();
      });
    }
  } else if (delta.class === 'ClientPayload') {
    const clientPayload = utils.decodeClientPayload(delta.payload);
    if (clientPayload && clientPayload.deltas) {
      for (const delta of clientPayload.deltas) {
        if (delta.deltaMessageReaction && !!ctx.globalOptions.listenEvents) {
          const messageReaction = {
            type: 'message_reaction',
            threadID: (delta.deltaMessageReaction.threadKey.threadFbId ? delta.deltaMessageReaction.threadKey.threadFbId : delta.deltaMessageReaction.threadKey.otherUserFbId).toString(),
            messageID: delta.deltaMessageReaction.messageId,
            reaction: delta.deltaMessageReaction.reaction,
            senderID: delta.deltaMessageReaction.senderId.toString(),
            userID: delta.deltaMessageReaction.userId.toString(),
          };
          globalCallback(null, messageReaction);
        } else if (delta.deltaRecallMessageData && !!ctx.globalOptions.listenEvents) {
          const messageUnsend = {
            type: 'message_unsend',
            threadID: (delta.deltaRecallMessageData.threadKey.threadFbId ? delta.deltaRecallMessageData.threadKey.threadFbId : delta.deltaRecallMessageData.threadKey.otherUserFbId).toString(),
            messageID: delta.deltaRecallMessageData.messageID,
            senderID: delta.deltaRecallMessageData.senderID.toString(),
            deletionTimestamp: delta.deltaRecallMessageData.deletionTimestamp,
            timestamp: delta.deltaRecallMessageData.timestamp,
          };
          globalCallback(null, messageUnsend);
        } else if (delta.deltaMessageReply) {
          const mentions = utils.getMentions(delta.deltaMessageReply.message);

          const callbackToReturn = {
            type: 'message_reply',
            threadID: (delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId ? delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId : delta.deltaMessageReply.message.messageMetadata.threadKey.otherUserFbId).toString(),
            messageID: delta.deltaMessageReply.message.messageMetadata.messageId,
            senderID: delta.deltaMessageReply.message.messageMetadata.actorFbId.toString(),
            attachments: ( delta.deltaMessageReply.message.attachments || [] )
              .map((att) => {
                const mercury = JSON.parse(att.mercuryJSON);
                Object.assign(att, mercury);
                return att;
              })
              .map((att) => {
                let x;
                try {
                  x = utils._formatAttachment(att);
                } catch (ex) {
                  x = att;
                  x.error = ex;
                  x.type = 'unknown';
                }
                return x;
              }),
            args: (delta.deltaMessageReply.message.body || '').trim().split(/\s+/),
            body: delta.deltaMessageReply.message.body || '',
            isGroup: !!delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId,
            mentions,
            timestamp: parseInt(delta.deltaMessageReply.message.messageMetadata.timestamp),
            participantIDs: (delta.deltaMessageReply.message.participants || []).map((e) => e.toString()),
          };

          if (delta.deltaMessageReply.repliedToMessage) {
            const rmentions = utils.getMentions(delta.deltaMessageReply.repliedToMessage);

            callbackToReturn.messageReply = {
              threadID: (delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId ? delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId : delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.otherUserFbId).toString(),
              messageID: delta.deltaMessageReply.repliedToMessage.messageMetadata.messageId,
              senderID: delta.deltaMessageReply.repliedToMessage.messageMetadata.actorFbId.toString(),
              attachments: delta.deltaMessageReply.repliedToMessage.attachments
                .map((att) => {
                  const mercury = JSON.parse(att.mercuryJSON);
                  Object.assign(att, mercury);
                  return att;
                })
                .map((att) => {
                  let x;
                  try {
                    x = utils._formatAttachment(att);
                  } catch (ex) {
                    x = att;
                    x.error = ex;
                    x.type = 'unknown';
                  }
                  return x;
                }),
              args: (delta.deltaMessageReply.repliedToMessage.body || '').trim().split(/\s+/),
              body: delta.deltaMessageReply.repliedToMessage.body || '',
              isGroup: !!delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId,
              mentions: rmentions,
              timestamp: parseInt(delta.deltaMessageReply.repliedToMessage.messageMetadata.timestamp),
              participantIDs: (delta.deltaMessageReply.repliedToMessage.participants || []).map((e) => e.toString()),
            };
          } else if (delta.deltaMessageReply.replyToMessageId) {
            return defaultFuncs
              .post('https://www.facebook.com/api/graphqlbatch/', ctx.jar, {
                av: ctx.globalOptions.pageID,
                queries: JSON.stringify({
                  o0: {
                    doc_id: '2848441488556444',
                    query_params: {
                      thread_and_message_id: {
                        thread_id: callbackToReturn.threadID,
                        message_id: delta.deltaMessageReply.replyToMessageId.id,
                      },
                    },
                  },
                }),
              })
              .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
              .then((resData) => {
                if (resData[resData.length - 1].error_results > 0) throw resData[0].o0.errors;
                if (resData[resData.length - 1].successful_results === 0) throw {
                  error: 'forcedFetch: there was no successful_results',
                  res: resData
                };
                const fetchData = resData[0].o0.data.message;
                const mobj = {};
                if (fetchData.message && fetchData.message.ranges) {
                  for (const n in fetchData.message.ranges) {
                    if (fetchData.message.ranges[n] && fetchData.message.ranges[n].entity && fetchData.message.ranges[n].entity.id) {
                      mobj[fetchData.message.ranges[n].entity.id] = (fetchData.message.text || '').substr(fetchData.message.ranges[n].offset, fetchData.message.ranges[n].length);
                    }
                  }
                }

                callbackToReturn.messageReply = {
                  type: 'Message',
                  threadID: callbackToReturn.threadID,
                  messageID: fetchData.message_id,
                  senderID: fetchData.message_sender.id.toString(),
                  attachments: fetchData.message.blob_attachment.map((att) => utils._formatAttachment({
                    blob_attachment: att
                  })),
                  args: (fetchData.message.text || '').trim().split(/\s+/) || [],
                  body: fetchData.message.text || '',
                  isGroup: callbackToReturn.isGroup,
                  mentions: mobj,
                  timestamp: parseInt(fetchData.timestamp_precise),
                };
              })

              .catch((err) => log.error('forcedFetch', err))
              .finally(() => {
                if (ctx.globalOptions.autoMarkDelivery) {
                  markDelivery(ctx, api, callbackToReturn.threadID, callbackToReturn.messageID);
                }

                if (!ctx.globalOptions.selfListen && callbackToReturn.senderID === ctx.userID) return;
                globalCallback(null, callbackToReturn);
              });
          } else {
            callbackToReturn.delta = delta;
          }
          if (ctx.globalOptions.autoMarkDelivery) {
            markDelivery(ctx, api, callbackToReturn.threadID, callbackToReturn.messageID);
          }

          if (!ctx.globalOptions.selfListen && callbackToReturn.senderID === ctx.userID) return;
          globalCallback(null, callbackToReturn);
        }
      }

      return;
    }
  }
  switch (delta.class) {
    case 'ReadReceipt': {
      let fmtMsg;
      try {
        fmtMsg = utils.formatDeltaReadReceipt(delta);
      } catch (err) {
        return log.error('Lỗi Nhẹ', err);
      }
      globalCallback(null, fmtMsg);
      break;
    }
    case 'AdminTextMessage': {
      switch (delta.type) {
        case 'joinable_group_link_mode_change':
        case 'magic_words':
        case 'pin_messages_v2':
        case 'change_thread_theme':
        case 'change_thread_icon':
        case 'change_thread_nickname':
        case 'change_thread_admins':
        case 'change_thread_approval_mode':
        case 'group_poll':
        case 'messenger_call_log':
        case 'participant_joined_group_call': {
          let fmtMsg;
          try {
            fmtMsg = utils.formatDeltaEvent(delta);
          } catch (err) {
            console.log(delta);
            return log.error('Lỗi Nhẹ', err);
          }
          if (delta.type === 'change_thread_theme' && delta.untypedData) {
            try {
              var themeData = delta.untypedData;
              if (themeData.theme_id && themeData.theme_name_with_subtitle) {
                var cleanName = themeData.theme_name_with_subtitle.replace(/[^a-zA-Z0-9]/g, "");
                if (cleanName.length > 0 && api.threadColors) {
                  api.threadColors[cleanName] = themeData.theme_id.toString();
                }
              }
            } catch (e) {}
          }
          globalCallback(null, fmtMsg);
          break;
        }
      }
      break;
    }

    //For group images
    case 'ForcedFetch': {
      if (!delta.threadKey) return;
      const mid = delta.messageId;
      const tid = delta.threadKey.threadFbId;

      if (mid && tid) {
        const form = {
          av: ctx.globalOptions.pageID,
          queries: JSON.stringify({
            o0: {
              doc_id: '2848441488556444',
              query_params: {
                thread_and_message_id: {
                  thread_id: tid.toString(),
                  message_id: mid,
                },
              },
            },
          }),
        };
        defaultFuncs
          .post('https://www.facebook.com/api/graphqlbatch/', ctx.jar, form)
          .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
          .then((resData) => {
            if (resData[resData.length - 1].error_results > 0) throw resData[0].o0.errors;

            if (resData[resData.length - 1].successful_results === 0) throw {
              error: 'forcedFetch: there was no successful_results',
              res: resData
            };

            const fetchData = resData[0].o0.data.message;

            if (utils.getType(fetchData) === 'Object') {
              switch (fetchData.__typename) {
                case 'ThreadImageMessage':
                  if (!ctx.globalOptions.selfListen && fetchData.message_sender && fetchData.message_sender.id.toString() === ctx.userID) return;
                  if (!ctx.loggedIn) return;
                  log.info('forcedFetch', `[Nhóm ${tid}] UID ${fetchData.message_sender ? fetchData.message_sender.id : '?'} đã đổi ảnh nhóm`);

                  globalCallback(null, {
                    type: 'change_thread_image',
                    threadID: utils.formatID(tid.toString()),
                    snippet: fetchData.snippet,
                    timestamp: fetchData.timestamp_precise,
                    author: fetchData.message_sender ? fetchData.message_sender.id : null,
                    image: {
                      attachmentID: fetchData.image_with_metadata && fetchData.image_with_metadata.legacy_attachment_id,
                      width: fetchData.image_with_metadata && fetchData.image_with_metadata.original_dimensions && fetchData.image_with_metadata.original_dimensions.x,
                      height: fetchData.image_with_metadata && fetchData.image_with_metadata.original_dimensions && fetchData.image_with_metadata.original_dimensions.y,
                      url: fetchData.image_with_metadata && fetchData.image_with_metadata.preview && fetchData.image_with_metadata.preview.uri,
                    },
                  });
                  break;
                case 'UserMessage': {
                  if (!ctx.globalOptions.selfListen && fetchData.message_sender && fetchData.message_sender.id.toString() === ctx.userID) return;
                  if (!ctx.loggedIn) return;
                  const { event, summary } = formatForcedFetchUserMessage(fetchData, tid);
                  log.info('forcedFetch', `[${event.isGroup ? 'Nhóm' : 'Inbox'} ${event.threadID}] UID ${event.senderID}: ${summary}`);
                  globalCallback(null, event);
                  break;
                }
                default:
                  log.error('forcedFetch', `Unhandled __typename: ${fetchData.__typename || 'unknown'}`);
              }
            } else {
              log.error('forcedFetch', fetchData);
            }
          })
          .catch((err) => log.error('forcedFetch', err));
      }
      break;
    }
    case 'ThreadName':
    case 'ParticipantsAddedToGroupThread':
    case 'ParticipantLeftGroupThread': {
      let formattedEvent;
      try {
        formattedEvent = utils.formatDeltaEvent(delta);
      } catch (err) {
        console.log(err);
        return log.error('Lỗi Nhẹ', err);
      }

      if (!ctx.globalOptions.selfListen && formattedEvent.author.toString() === ctx.userID) return;
      if (!ctx.loggedIn) return;
      globalCallback(null, formattedEvent);
      break;
    }
    case 'NewMessage': {
      const hasLiveLocation = delta => {
        const attachment = delta.attachments?.[0]?.mercury?.extensible_attachment;
        const storyAttachment = attachment?.story_attachment;
        return storyAttachment?.style_list?.includes('message_live_location');
      };
      
      if (delta.attachments?.length === 1 && hasLiveLocation(delta)) {
        delta.class = 'UserLocation';
        
        try {
          const fmtMsg = utils.formatDeltaEvent(delta);
          globalCallback(null, fmtMsg);
        } catch (err) {
          console.log(delta);
          log.error('Lỗi Nhẹ', err);
        }
      }
      break;
    }
  }
}

function markDelivery(ctx, api, threadID, messageID) {
  if (threadID && messageID) {
    api.markAsDelivered(threadID, messageID, (err) => {
      if (err) log.error('markAsDelivered', err);
      else {
        if (ctx.globalOptions.autoMarkRead) {
          api.markAsRead(threadID, (err) => {
            if (err) log.error('markAsDelivered', err);
          });
        }
      }
    });
  }
}



module.exports = function(defaultFuncs, api, ctx) {
  var globalCallback = identity;
  var okeoke;
  getSeqID = function getSeqID() {
    ctx.t_mqttCalled = false;
    defaultFuncs
      .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, form)
      .then(res => {
        okeoke = res;
        return res;
      })
      .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
      .then((resData) => {
        if (utils.getType(resData) != "Array") {
          if (okeoke.request.uri && okeoke.request.uri.href.includes("https://www.facebook.com/checkpoint/")) {
            if (okeoke.request.uri.href.includes('601051028565049')) {
                return global.Fca.BypassAutomationNotification(undefined, ctx.jar, ctx.globalOptions, undefined ,process.env.UID)
            }
          }
          if (global.Fca.Require.FastConfig.AutoLogin) {
            return global.Fca.Require.logger.Warning(global.Fca.Require.Language.Index.AutoLogin, function() {
              return global.Fca.Action('AutoLogin');
            });
          } else if (!global.Fca.Require.FastConfig.AutoLogin) {
            return global.Fca.Require.logger.Error(global.Fca.Require.Language.Index.ErrAppState);
          }
          return;
        } else {
          if (resData && resData[resData.length - 1].error_results > 0) throw resData[0].o0.errors;
          if (resData[resData.length - 1].successful_results === 0) throw {
            error: "getSeqId: there was no successful_results",
            res: resData
          };
          if (resData[0].o0.data.viewer.message_threads.sync_sequence_id) {
            ctx.lastSeqId = resData[0].o0.data.viewer.message_threads.sync_sequence_id;
            listenMqtt(defaultFuncs, api, ctx, globalCallback);
          } else throw {
            error: "getSeqId: no sync_sequence_id found.",
            res: resData
          };
        }
      })
      .catch((err) => {
        log.error("getSeqId", err);
        if (okeoke.request.uri && okeoke.request.uri.href.includes("https://www.facebook.com/checkpoint/")) {
              if (okeoke.request.uri.href.includes('601051028565049')) {
                  return global.Fca.BypassAutomationNotification(undefined, ctx.jar, ctx.globalOptions, undefined ,process.env.UID)
              }
          }
        if (utils.getType(err) == "Object" && err.error === global.Fca.Require.Language.Index.ErrAppState) ctx.loggedIn = false;
        return globalCallback(err);
      });
  };

  return function(callback) {
    class MessageEmitter extends EventEmitter {
      stopListening(callback) {
        callback = callback || (() => {});
        globalCallback = identity;
        if (ctx.mqttClient) {
          ctx.mqttClient.unsubscribe("/webrtc");
          ctx.mqttClient.unsubscribe("/rtc_multi");
          ctx.mqttClient.unsubscribe("/onevc");
          ctx.mqttClient.publish("/browser_close", "{}");
          ctx.mqttClient.end(false, function(...data) {
            ctx.mqttClient = undefined;
          });
        }
        global.Fca.Data.StopListening = true;
      }
    }

    var msgEmitter = new MessageEmitter();
    globalCallback = (callback || function(error, message) {
      if (error) return msgEmitter.emit("error", error);
      msgEmitter.emit("message", message);
    });

    if (ctx.e2eeClient && !ctx.e2eeListenerRegistered) {
      ctx.e2eeListenerRegistered = true;
      ctx.e2eeClient.onEvent(function(e2eeEvent) {
        if (!e2eeEvent) return;
        if (e2eeEvent.type === "e2ee_message") {
          var data = e2eeEvent.data || {};
          var threadID = (data.threadId || "").toString();
          var senderID = (data.senderJid || "").split(".")[0] || data.senderId || threadID;

          if (ctx.e2eeThreads) {
            ctx.e2eeThreads.add(threadID);
            ctx.e2eeThreads.add(senderID);
          }
          if (ctx.threadToUserMap && threadID && senderID) {
            ctx.threadToUserMap.set(threadID, senderID);
          }

          var formattedEvent = {
            type: "e2ee_message",
            senderID: senderID,
            body: data.text || data.body || "",
            threadID: threadID,
            messageID: data.messageId || data.mid || utils.generateOfflineThreadingID(),
            timestamp: data.timestamp || Date.now(),
            isGroup: false,
            isE2EE: true,
            data: data
          };

          if (typeof globalCallback === "function") {
            globalCallback(null, formattedEvent);
          }
        } else if (e2eeEvent.type === "e2ee_connected") {
          log.info("listenMqtt", "[E2EE] Stream E2EE đã sẵn sàng");
        }
      });
    }

    //Reset some stuff
    if (!ctx.firstListen) ctx.lastSeqId = null;
    ctx.syncToken = undefined;
    ctx.t_mqttCalled = false;

    //Same request as getThreadList
    form = {
      av: ctx.globalOptions.pageID,
      queries: JSON.stringify({
        o0: {
          doc_id: '3336396659757871',
          query_params: {
            limit: 1,
            before: null,
            tags: ['INBOX'],
            includeDeliveryReceipts: false,
            includeSeqID: true,
          },
        },
      }),
    };


    if (!ctx.firstListen || !ctx.lastSeqId) getSeqID();
    else listenMqtt(defaultFuncs, api, ctx, globalCallback);
    ctx.firstListen = false;

    return msgEmitter;
  };
};

module.exports._formatForcedFetchUserMessage = formatForcedFetchUserMessage;