// src/core/conversationMemory.js
// Conversation memory with advanced context window management
// Prevents context overflow and tracks token usage

import { logger } from '../utils/logger.js';

/**
 * Conversation memory with bounded context window
 * Prevents LLM context overflow by intelligently trimming old messages
 */
export class ConversationMemory {
  constructor({ maxTurns = 10, maxChars = 12000, maxTokens = 2000 } = {}) {
    this.maxTurns = maxTurns;
    this.maxChars = maxChars;
    this.maxTokens = maxTokens;
    this.messages = [];
    this.systemPromptTokens = 0;
    this.currentTokenCount = 0;
  }

  /**
   * Add message to conversation
   * Automatically trims if necessary
   *
   * @param {object} message - Message object {role, content, tokens?}
   */
  add(message) {
    if (!message || !message.content) {
      logger.warn('Attempted to add invalid message to conversation memory');
      return;
    }

    // Estimate tokens if not provided
    if (!message.tokens) {
      message.tokens = this.estimateTokens(message.content);
    }

    this.messages.push(message);
    this.currentTokenCount += message.tokens;

    // Trim to stay within limits
    this.trim();
  }

  /**
   * Estimate token count for text
   * Uses rough approximation: 1 token ≈ 4 characters or 1 word
   *
   * @param {string} text - Text to estimate
   * @returns {number} Estimated token count
   */
  estimateTokens(text) {
    if (!text) return 0;

    // Rough heuristic: avg 4.5 chars per token
    const charBasedEstimate = Math.ceil(text.length / 4.5);

    // Also try word-based: avg 1.3 tokens per word
    const words = text.split(/\s+/).length;
    const wordBasedEstimate = Math.ceil(words * 1.3);

    // Use average of both methods
    return Math.ceil((charBasedEstimate + wordBasedEstimate) / 2);
  }

  /**
   * Trim messages to stay within limits
   * Keeps most recent messages, removes oldest
   */
  trim() {
    let changed = false;

    // Constraint 1: Max number of turns
    while (this.messages.length > this.maxTurns) {
      const removed = this.messages.shift();
      this.currentTokenCount -= removed.tokens || 0;
      changed = true;
    }

    // Constraint 2: Max total characters
    let totalChars = this.messages.reduce((sum, msg) => sum + String(msg.content || '').length, 0);
    while (totalChars > this.maxChars && this.messages.length > 1) {
      const removed = this.messages.shift();
      totalChars -= String(removed.content || '').length;
      this.currentTokenCount -= removed.tokens || 0;
      changed = true;
    }

    // Constraint 3: Max tokens
    while (this.currentTokenCount > this.maxTokens && this.messages.length > 1) {
      const removed = this.messages.shift();
      this.currentTokenCount -= removed.tokens || 0;
      changed = true;
    }

    if (changed) {
      logger.info(
        `Conversation memory trimmed: ${this.messages.length} turns, ${this.currentTokenCount} tokens`
      );
    }
  }

  /**
   * Get conversation context for LLM
   * Formats messages for Ollama API
   *
   * @returns {Array} Messages array for LLM
   */
  toArray() {
    return this.messages.map((msg) => ({
      role: msg.role || 'user',
      content: msg.content || '',
    }));
  }

  /**
   * Get memory statistics
   *
   * @returns {object} Stats object
   */
  getStats() {
    return {
      messageCount: this.messages.length,
      totalChars: this.messages.reduce((sum, msg) => sum + String(msg.content || '').length, 0),
      estimatedTokens: this.currentTokenCount,
      systemPromptTokens: this.systemPromptTokens,
      totalWithSystem: this.currentTokenCount + this.systemPromptTokens,
      maxTokens: this.maxTokens,
      utilizationPercent:
        Math.round(
          ((this.currentTokenCount + this.systemPromptTokens) / this.maxTokens) * 100
        ) || 0,
    };
  }

  /**
   * Set system prompt token count for accurate utilization tracking
   *
   * @param {number} tokens - Token count of system prompt
   */
  setSystemPromptTokens(tokens) {
    this.systemPromptTokens = Math.max(0, tokens);
  }

  /**
   * Get warning if context usage is high
   *
   * @returns {string|null} Warning message if needed
   */
  getContextWarning() {
    const stats = this.getStats();

    if (stats.utilizationPercent > 90) {
      return `⚠️ Context window nearly full (${stats.utilizationPercent}%). Memory will be aggressively trimmed.`;
    } else if (stats.utilizationPercent > 75) {
      return `⚠️ Context window at ${stats.utilizationPercent}%. Older messages may be forgotten.`;
    }

    return null;
  }

  /**
   * Create a summary of conversation for emergency context recovery
   * Used when memory is cleared but we want to preserve key facts
   *
   * @returns {object} Summary object
   */
  summarize() {
    const summary = {
      messageCount: this.messages.length,
      timespan: this.messages.length > 0
        ? `${this.messages[0].timestamp || 'unknown'} to ${this.messages[this.messages.length - 1].timestamp || 'now'}`
        : 'empty',
      userMessages: this.messages.filter((m) => m.role === 'user').length,
      assistantMessages: this.messages.filter((m) => m.role === 'assistant').length,
      keyTopics: this.extractKeyTopics(),
    };
    return summary;
  }

  /**
   * Extract key topics from conversation
   *
   * @returns {Array<string>} Key topics
   */
  extractKeyTopics() {
    const topics = new Set();

    for (const msg of this.messages) {
      const content = msg.content || '';

      // Look for URLs
      const urls = content.match(/https?:\/\/[^\s]+/g) || [];
      urls.forEach((url) => topics.add(`URL: ${url.split('/')[2]}`));

      // Look for common keywords
      const keywords = [
        'clone',
        'improve',
        'fix',
        'error',
        'bug',
        'issue',
        'screenshot',
        'CSS',
        'HTML',
      ];
      for (const keyword of keywords) {
        if (content.toLowerCase().includes(keyword.toLowerCase())) {
          topics.add(keyword);
        }
      }
    }

    return Array.from(topics);
  }

  /**
   * Clear all messages
   */
  clear() {
    this.messages = [];
    this.currentTokenCount = 0;
  }

  /**
   * Load from checkpoint/session
   *
   * @param {Array} savedMessages - Saved messages array
   */
  load(savedMessages) {
    this.clear();

    if (!Array.isArray(savedMessages)) return;

    for (const msg of savedMessages) {
      this.add(msg);
    }
  }
}
