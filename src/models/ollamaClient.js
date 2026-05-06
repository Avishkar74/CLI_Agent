import axios from 'axios';

const OLLAMA_BASE = process.env.OLLAMA_BASE || 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen2.5:7b';

export async function checkOllama() {
  try {
    const res = await axios.get(`${OLLAMA_BASE}/api/tags`, { timeout: 3000 });
    const models = res.data?.models?.map((m) => m.name) || [];
    return { running: true, models };
  } catch {
    return { running: false, models: [] };
  }
}

export async function chat(messages, model = DEFAULT_MODEL, options = {}) {
  try {
    const timeoutMs = options.timeoutMs ?? 120000;
    const response = await axios.post(
      `${OLLAMA_BASE}/api/chat`,
      {
        model,
        messages,
        stream: false,
        options: {
          temperature: options.temperature ?? 0.3,
          num_predict: options.num_predict ?? 4096,
          top_p: options.top_p ?? 0.9,
        },
      },
      { timeout: timeoutMs }
    );

    return {
      success: true,
      content: response.data.message?.content || '',
      model: response.data.model,
      done: response.data.done,
    };
  } catch (error) {
    return { success: false, error: error.message, content: '' };
  }
}

export async function chatStructured(messages, schema, model = DEFAULT_MODEL, options = {}) {
  try {
    const timeoutMs = options.timeoutMs ?? 120000;
    const response = await axios.post(
      `${OLLAMA_BASE}/api/chat`,
      {
        model,
        messages,
        stream: false,
        format: schema,
        options: {
          temperature: options.temperature ?? 0.1,
          num_predict: options.num_predict ?? 2048,
        },
      },
      { timeout: timeoutMs }
    );

    const content = response.data.message?.content || '';
    try {
      return { success: true, data: JSON.parse(content), raw: content };
    } catch (err) {
      return { success: false, error: `JSON parse failed: ${err.message}`, raw: content };
    }
  } catch (error) {
    return { success: false, error: error.message, raw: '' };
  }
}

export async function generate(prompt, model = DEFAULT_MODEL, options = {}) {
  try {
    const timeoutMs = options.timeoutMs ?? 180000;
    const response = await axios.post(
      `${OLLAMA_BASE}/api/generate`,
      {
        model,
        prompt,
        stream: false,
        options: {
          temperature: options.temperature ?? 0.2,
          num_predict: options.num_predict ?? 8192,
        },
      },
      { timeout: timeoutMs }
    );

    return {
      success: true,
      content: response.data.response || '',
      done: response.data.done,
    };
  } catch (error) {
    return { success: false, error: error.message, content: '' };
  }
}

export const TOOL_DISPATCH_SCHEMA = {
  type: 'object',
  properties: {
    tool: { type: 'string' },
    args: { type: 'object' },
    reasoning: { type: 'string' },
  },
  required: ['tool', 'args'],
};
