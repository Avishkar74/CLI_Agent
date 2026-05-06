import path from 'path';
import { chatStructured, chat, TOOL_DISPATCH_SCHEMA } from './ollama.js';
import { runClonePipeline } from './pipeline/pipelineRunner.js';
import { logEvent } from './utils/logger.js';

const CLONE_URL_REGEX = /https?:\/\/[^\s]+/i;
const BARE_DOMAIN_REGEX = /\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/i;

export class WebsiteClonerAgent {
  constructor(model = process.env.OLLAMA_MODEL || 'qwen2.5:7b') {
    this.model = model;
    this.sessionCounter = 0;
    this.lastCloneUrl = null;
  }

  async chat(input) {
    const text = String(input || '').trim();
    const lower = text.toLowerCase();

    const urlMatch = input.match(CLONE_URL_REGEX);
    if (urlMatch) {
      return { type: 'clone', url: urlMatch[0] };
    }

    const normalized = lower;
    if (normalized.startsWith('clone ')) {
      const remainder = input.trim().slice(6).trim();
      const domainMatch = remainder.match(BARE_DOMAIN_REGEX);
      if (domainMatch) {
        const raw = domainMatch[0];
        const url = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
        return { type: 'clone', url };
      }
    }

    // LLM-first orchestration for conversational UX.
    const orchestrated = await this.routeIntentWithLLM(text, lower);
    if (orchestrated) return orchestrated;

    return {
      type: 'chat',
      message: 'I can help with cloning and visual analysis. Try: clone scaler.com, help, compare screenshots.',
    };
  }

  async routeIntentWithLLM(text, lower) {
    const schema = {
      type: 'object',
      properties: {
        intent: {
          type: 'string',
          enum: ['chat', 'clone', 'help', 'image_analysis', 'screenshot_compare', 'improve_clone', 'create_folder', 'unknown'],
        },
        response: { type: 'string' },
        url: { type: 'string' },
        folder_name: { type: 'string' },
      },
      required: ['intent'],
    };

    const messages = [
      {
        role: 'system',
        content:
          'You are the router+assistant for a Website Cloner CLI. Decide intent and produce concise helpful text.\n' +
          'Rules:\n' +
          '- If user wants website cloning, intent=clone and include absolute url. Add https:// when user gives bare domain.\n' +
          '- For greetings/general questions, intent=chat and provide natural response.\n' +
          '- For "what can you do"/help, intent=help.\n' +
          '- For image-related asks, intent=image_analysis.\n' +
          '- For screenshot compare asks, intent=screenshot_compare.\n' +
          '- For improve/repair clone asks, intent=improve_clone.\n' +
          '- If user asks to create/make a folder, intent=create_folder and provide folder_name only.\n' +
          '- Keep response short and friendly.',
      },
      { role: 'user', content: text },
    ];

    const routed = await chatStructured(messages, schema, this.model, { temperature: 0.1, timeoutMs: 12000 });
    if (!routed?.success || !routed.data) {
      // If structured parsing fails, still use Qwen for conversational reply
      // so UX doesn't fall back to hardcoded templates.
      const conversational = await chat(
        [
          {
            role: 'system',
            content:
              'You are a friendly AI website-cloning assistant in a CLI.\n' +
              'Respond naturally and concisely.\n' +
              'If user asks what you can do, mention cloning, screenshot comparison, and image analysis guidance.\n' +
              'If user asks a general question, answer it directly.\n' +
              'Do not output JSON.',
          },
          { role: 'user', content: text },
        ],
        this.model,
        { temperature: 0.3, timeoutMs: 15000 }
      );

      if (conversational?.success && conversational.content?.trim()) {
        return { type: 'chat', message: conversational.content.trim() };
      }

      // Last-resort minimal fallback only if LLM is unavailable.
      if (/^(hi|hello|hey|yo)\b/.test(lower)) {
        return {
          type: 'chat',
          message:
            'Hey! I can clone websites, compare screenshots, and guide visual improvements.\n\nTry:\n- clone scaler.com\n- compare screenshots\n- analyze-image ./path/to/image.png\n- help',
        };
      }
      return null;
    }

    const intent = String(routed.data.intent || 'unknown');
    const response = String(routed.data.response || '').trim();
    const llmUrl = String(routed.data.url || '').trim();
    const folderName = String(routed.data.folder_name || '').trim();

    if (intent === 'clone') {
      const raw = llmUrl || text;
      const urlMatch = raw.match(CLONE_URL_REGEX);
      if (urlMatch) return { type: 'clone', url: urlMatch[0] };
      const domainMatch = raw.match(BARE_DOMAIN_REGEX);
      if (domainMatch) {
        const domain = domainMatch[0];
        return { type: 'clone', url: domain.startsWith('http') ? domain : `https://${domain}` };
      }
    }

    if (intent === 'help') {
      return {
        type: 'chat',
        message:
          response ||
          'I can help with:\n- clone scaler.com\n- compare screenshots\n- analyze-image ./hero.png\n- improve',
      };
    }

    if (intent === 'image_analysis') {
      return {
        type: 'chat',
        message:
          response ||
          'Yes — I can help with images. Use `analyze-image ./path/to/image.png` (or share an image in chat) and I will guide the analysis.',
      };
    }

    if (intent === 'screenshot_compare') {
      return {
        type: 'chat',
        message:
          response ||
          'After cloning, screenshots are saved in `output/compare`. Ask me to compare and interpret visual differences.',
      };
    }

    if (intent === 'improve_clone') {
      return {
        type: 'chat',
        message:
          response ||
          'Run `improve` after a clone and I will do another refinement pass focused on visual issues.',
      };
    }

    if (intent === 'create_folder') {
      const cleaned = folderName || extractFolderNameFromText(text);
      if (cleaned) {
        return { type: 'create_folder', folderName: cleaned };
      }
    }

    return {
      type: 'chat',
      message:
        response ||
        'I can chat, clone websites, analyze images, and compare visual results. Try `help` for examples.',
    };
  }

  async cloneWebsite(url, outDir = 'output') {
    this.lastCloneUrl = url;
    this.sessionCounter += 1;
    const session = {
      sessionId: `session_${this.sessionCounter}`,
      url,
    };

    await logEvent('INFO', 'clone_start', { url, outDir, model: this.model });
    const results = await runClonePipeline(url, session);
    await logEvent('INFO', 'clone_complete', { url, outDir, phases: Object.keys(results) });
    return path.resolve(outDir);
  }

  async improveClone(url, instruction = '') {
    await logEvent('INFO', 'improve_start', { url, instruction });
    const outputPath = await this.cloneWebsite(url);
    await logEvent('INFO', 'improve_complete', { url, instruction, outputPath });
    return { success: true, outputPath };
  }
}

function extractFolderNameFromText(text) {
  const m = String(text || '').match(/\b(?:create|make)\s+(?:me\s+)?(?:a\s+)?folder(?:\s+named)?\s+["']?([a-zA-Z0-9._-]+)["']?/i);
  return m?.[1] || '';
}

export async function runAgent(options = {}) {
  const agent = new WebsiteClonerAgent(options.model);
  const chatResult = await agent.chat(options.url || options.input || '');
  if (chatResult.type === 'clone') {
    return agent.cloneWebsite(chatResult.url, options.outDir);
  }
  return chatResult;
}

export { chatStructured, chat, TOOL_DISPATCH_SCHEMA };
