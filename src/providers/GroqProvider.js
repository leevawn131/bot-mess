const BaseProvider = require('./BaseProvider');
const axios = require('axios');
const path = require('path');
const logger = require(path.resolve(__dirname, '../utils/logger'));
require("dotenv").config({ path: path.resolve(__dirname, '../../.env') });

class GroqProvider extends BaseProvider {
    constructor() {
        super('Groq');
        this.apiKey = process.env.GROQ_APIKEY || '';
        this.baseUrl = 'https://api.groq.com/openai/v1/chat/completions';
        this.defaultModel = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
    }

    async chat(prompt, options = {}) {
        const apiKey = options.apiKey || this.apiKey || process.env.GROQ_APIKEY || '';
        if (!apiKey) {
            throw new Error('Groq API Key is missing in environment (GROQ_APIKEY)');
        }

        const model = options.model || this.defaultModel;
        const startTime = Date.now();

        const rawMessages = Array.isArray(prompt)
            ? prompt
            : [{ role: 'user', content: prompt }];

        const messages = rawMessages.map(m => {
            if (m.role === 'assistant' && (m.toolCalls || m.tool_calls)) {
                const calls = m.toolCalls || m.tool_calls;
                return {
                    role: 'assistant',
                    content: m.content || null,
                    tool_calls: calls.map(tc => {
                        if (tc.type === 'function' && tc.function) return tc;
                        return {
                            id: tc.id || `call_${Date.now()}`,
                            type: 'function',
                            function: {
                                name: tc.name,
                                arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {})
                            }
                        };
                    })
                };
            }
            if (m.role === 'tool') {
                return {
                    role: 'tool',
                    tool_call_id: m.tool_call_id || m.toolCallId || 'call_default',
                    content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || {})
                };
            }
            return {
                role: m.role,
                content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
            };
        });

        const payload = {
            model,
            messages,
            temperature: options.temperature ?? 0.7,
            max_tokens: options.maxTokens || 800,
            response_format: options.jsonMode ? { type: 'json_object' } : undefined
        };

        if (Array.isArray(options.tools) && options.tools.length > 0) {
            payload.tools = options.tools;
            payload.tool_choice = options.toolChoice || 'auto';
        }

        let response;
        try {
            response = await axios.post(
                this.baseUrl,
                payload,
                {
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: options.timeout || 10000
                }
            );
        } catch (err) {
            const errDetail = err.response?.data ? JSON.stringify(err.response.data) : err.message;
            logger.error(`❌ [GroqProvider] Lỗi API Groq (${err.response?.status || 'network'}): ${errDetail}`);
            const enhancedErr = new Error(`Groq API Error (${err.response?.status}): ${errDetail}`);
            enhancedErr.status = err.response?.status;
            enhancedErr.response = err.response;
            throw enhancedErr;
        }

        const latencyMs = Date.now() - startTime;
        const choiceMsg = response.data?.choices?.[0]?.message || {};
        const text = choiceMsg.content || '';
        const usage = response.data?.usage || {};

        const rawToolCalls = choiceMsg.tool_calls || [];
        const toolCalls = rawToolCalls.map(tc => {
            let parsedArgs = {};
            try {
                parsedArgs = typeof tc.function?.arguments === 'string'
                    ? JSON.parse(tc.function.arguments)
                    : (tc.function?.arguments || {});
            } catch (_) {}
            return {
                id: tc.id || `call_${Date.now()}`,
                name: tc.function?.name || 'unknown',
                arguments: parsedArgs
            };
        });

        return {
            text,
            toolCalls,
            promptTokens: usage.prompt_tokens || 0,
            completionTokens: usage.completion_tokens || 0,
            latencyMs,
            provider: this.name,
            model
        };
    }

    async health() {
        return { ok: Boolean(this.apiKey), provider: this.name };
    }
}

module.exports = GroqProvider;
