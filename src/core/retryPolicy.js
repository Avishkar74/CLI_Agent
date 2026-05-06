// src/core/retryPolicy.js
// Retry framework with exponential backoff and jitter
// Handles transient failures gracefully

/**
 * Execute function with retry logic
 *
 * @param {Function} fn - Async function to execute
 * @param {object} options - Retry configuration
 * @param {number} options.maxRetries - Max number of retries (default: 3)
 * @param {number} options.initialDelayMs - Initial delay in milliseconds (default: 100)
 * @param {number} options.maxDelayMs - Maximum delay between retries (default: 10000)
 * @param {number} options.backoffMultiplier - Exponential backoff multiplier (default: 2)
 * @param {Function} options.shouldRetry - Function to determine if error is retryable (default: always retry)
 * @param {Function} options.onRetry - Callback when retry happens
 * @returns {Promise<any>} Result of function
 * @throws {Error} After all retries exhausted
 */
export async function retryWithBackoff(fn, options = {}) {
  const {
    maxRetries = 3,
    initialDelayMs = 100,
    maxDelayMs = 10000,
    backoffMultiplier = 2,
    shouldRetry = () => true,
    onRetry = null,
  } = options;

  let lastError;
  let delay = initialDelayMs;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;

      if (attempt >= maxRetries) {
        // Out of retries
        break;
      }

      // Check if error is retryable
      if (!shouldRetry(error, attempt)) {
        throw error;
      }

      // Calculate delay with jitter
      const jitter = 1 + (Math.random() * 0.2 - 0.1); // +/-10% jitter around base delay
      const actualDelay = Math.min(delay * jitter, maxDelayMs);

      if (onRetry) {
        onRetry({
          attempt,
          error,
          nextDelayMs: actualDelay,
          message: `Retry attempt ${attempt + 1}/${maxRetries} after ${actualDelay.toFixed(0)}ms`,
        });
      }

      // Wait before retry
      await new Promise((r) => setTimeout(r, actualDelay));

      // Exponential backoff
      delay = Math.min(delay * backoffMultiplier, maxDelayMs);
    }
  }

  throw new Error(
    `Operation failed after ${maxRetries} retries. Last error: ${lastError?.message || 'unknown'}`
  );
}

/**
 * Commonly used retry policies
 */
export const RETRY_POLICIES = {
  /**
   * Network transient errors (timeouts, temporary unavailable)
   */
  network: {
    maxRetries: 5,
    initialDelayMs: 100,
    maxDelayMs: 30000,
    backoffMultiplier: 2,
    shouldRetry: (error) => {
      const message = error?.message || '';
      return (
        message.includes('timeout') ||
        message.includes('ECONNREFUSED') ||
        message.includes('ETIMEDOUT') ||
        message.includes('temporarily unavailable') ||
        error?.code === 'ETIMEDOUT' ||
        error?.code === 'ECONNREFUSED'
      );
    },
  },

  /**
   * Browser/Puppeteer transient errors
   */
  browser: {
    maxRetries: 3,
    initialDelayMs: 500,
    maxDelayMs: 5000,
    backoffMultiplier: 2,
    shouldRetry: (error) => {
      const message = error?.message || '';
      return (
        message.includes('Target page crashed') ||
        message.includes('Session closed') ||
        message.includes('Connection refused') ||
        message.includes('Timeout')
      );
    },
  },

  /**
   * Ollama transient errors
   */
  ollama: {
    maxRetries: 4,
    initialDelayMs: 200,
    maxDelayMs: 10000,
    backoffMultiplier: 2,
    shouldRetry: (error) => {
      const message = error?.message || '';
      return (
        message.includes('Connection refused') ||
        message.includes('ECONNREFUSED') ||
        message.includes('timeout') ||
        message.includes('unavailable') ||
        message.includes('503')
      );
    },
  },

  /**
   * File I/O transient errors (race conditions, permission timing)
   */
  fileIO: {
    maxRetries: 3,
    initialDelayMs: 50,
    maxDelayMs: 2000,
    backoffMultiplier: 2,
    shouldRetry: (error) => {
      const message = error?.message || '';
      return (
        message.includes('EACCES') ||
        message.includes('EBUSY') ||
        message.includes('already in use') ||
        message.includes('permission denied')
      );
    },
  },

  /**
   * Aggressive retry for critical operations
   */
  aggressive: {
    maxRetries: 10,
    initialDelayMs: 100,
    maxDelayMs: 60000,
    backoffMultiplier: 1.5,
    shouldRetry: () => true,
  },

  /**
   * Fast retry for operations that should succeed immediately
   */
  fast: {
    maxRetries: 2,
    initialDelayMs: 50,
    maxDelayMs: 500,
    backoffMultiplier: 2,
    shouldRetry: () => true,
  },
};

/**
 * Circuit breaker for repeated failures
 * Stops retrying if error rate exceeds threshold
 */
export class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold || 5;
    this.resetTimeoutMs = options.resetTimeoutMs || 60000;
    this.failureCount = 0;
    this.lastFailureTime = null;
    this.state = 'closed'; // 'closed', 'open', 'half-open'
  }

  /**
   * Check if operation should proceed
   * @returns {boolean} True if circuit allows operation
   */
  canExecute() {
    if (this.state === 'closed') return true;

    if (this.state === 'open') {
      // Check if timeout expired
      if (Date.now() - this.lastFailureTime > this.resetTimeoutMs) {
        this.state = 'half-open';
        this.failureCount = 0;
        return true;
      }
      return false;
    }

    // half-open state
    return true;
  }

  /**
   * Record success
   */
  recordSuccess() {
    this.failureCount = 0;
    this.state = 'closed';
  }

  /**
   * Record failure
   * @returns {boolean} True if circuit is now open
   */
  recordFailure() {
    this.failureCount++;
    this.lastFailureTime = Date.now();

    if (this.failureCount >= this.failureThreshold) {
      this.state = 'open';
      return true;
    }

    return false;
  }

  /**
   * Get current state
   */
  getState() {
    return {
      state: this.state,
      failureCount: this.failureCount,
      lastFailureTime: this.lastFailureTime,
    };
  }

  /**
   * Reset circuit
   */
  reset() {
    this.failureCount = 0;
    this.state = 'closed';
    this.lastFailureTime = null;
  }
}

/**
 * Execute with circuit breaker protection
 *
 * @param {Function} fn - Async function to execute
 * @param {CircuitBreaker} breaker - Circuit breaker instance
 * @param {object} retryOptions - Retry policy options
 * @returns {Promise<any>} Result of function
 * @throws {Error} If circuit is open or operation fails
 */
export async function executeWithCircuitBreaker(fn, breaker, retryOptions = {}) {
  if (!breaker.canExecute()) {
    throw new Error(
      `Circuit breaker is ${breaker.state}. Service temporarily unavailable. Retry in ${breaker.resetTimeoutMs}ms`
    );
  }

  try {
    const result = await retryWithBackoff(fn, retryOptions);
    breaker.recordSuccess();
    return result;
  } catch (error) {
    if (breaker.recordFailure()) {
      throw new Error(
        `Circuit breaker opened after ${breaker.failureThreshold} consecutive failures. Retry in ${breaker.resetTimeoutMs}ms`
      );
    }
    throw error;
  }
}

export default {
  retryWithBackoff,
  RETRY_POLICIES,
  CircuitBreaker,
  executeWithCircuitBreaker,
};
