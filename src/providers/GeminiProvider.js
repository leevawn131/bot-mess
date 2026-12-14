const path = require('path');
const BaseProvider = require('./BaseProvider');
const axios = require('axios');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

class GeminiProvider extends BaseProvider {
    constructor() {
        super('Gemini');
        this.apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
        this.defaultModel = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
    }

    async chat(prompt, options = {}) {
        const apiKey = options.apiKey || this.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
        if (!apiKey) {
            throw new Error('Gemini API Key is missing in environment (GEMINI_API_KEY)');
        }

        const model = options.model || this.defaultModel;
        const startTime = Date.now();

        const rawMessages = Array.isArray(prompt)
            ? prompt
            : [{ role: 'user', content: String(prompt || '') }];

        const systemParts = [];
        const contents = [];

        for (const m of rawMessages) {
            const textContent = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
            if (m.role === 'system') {
                if (textContent.trim()) systemParts.push({ text: textContent });
                continue;
            }
            if (m.role === 'tool') {
                contents.push({
                    role: 'user',
                    parts: [{ text: `[Tool Result]: ${textContent}` }]
                });
                continue;
            }
            contents.push({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: textContent || ' ' }]
            });
        }

        if (contents.length === 0) {
            contents.push({ role: 'user', parts: [{ text: 'Xin chào' }] });
        }

        const payload = {
            contents,
            generationConfig: {
                temperature: options.temperature ?? 0.7,
                maxOutputTokens: options.maxTokens || 800,
                ...(options.jsonMode ? { responseMimeType: 'application/json' } : {})
            }
        };

        if (systemParts.length > 0) {
            payload.systemInstruction = { parts: systemParts };
        }

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

        const response = await axios.post(
            url,
            payload,
            {
                headers: {
                    'x-goog-api-key': apiKey,
                    'Content-Type': 'application/json'
                },
                timeout: options.timeout || 10000
            }
        );

        const latencyMs = Date.now() - startTime;
        const parts = response.data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map(p => p.text || '').join('').trim();
        const usage = response.data?.usageMetadata || {};

        return {
            text,
            toolCalls: [],
            promptTokens: usage.promptTokenCount || 0,
            completionTokens: usage.candidatesTokenCount || 0,
            latencyMs,
            provider: this.name,
            model
        };
    }

    async health() {
        return { ok: Boolean(this.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY), provider: this.name };
    }
}

module.exports = GeminiProvider;
