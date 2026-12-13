import { Injectable } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { env } from '../config/env';

/**
 * Shared Claude client. Credentials come from ANTHROPIC_API_KEY (or a local `ant auth login`).
 * Requests use the server-side refusal fallback so a declined request is retried on another
 * model inside the same call.
 */
@Injectable()
export class ClaudeService {
  private client?: Anthropic;

  get api(): Anthropic {
    this.client ??= new Anthropic();
    return this.client;
  }

  get model(): string {
    return env.claudeModel;
  }

  /** Extra request fields every call sends. */
  get common() {
    return {
      model: this.model,
      betas: ['server-side-fallback-2026-07-01'] as Anthropic.Beta.AnthropicBeta[],
      fallbacks: 'default' as const,
    };
  }
}
