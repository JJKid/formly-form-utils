import { Injectable } from '@angular/core';
import { ConfigService } from './config.service';
import { FormlyRuntimeLogLevel, FormlyRuntimeLogger } from '../tokens/formly-runtime-config.interface';

const LOG_LEVEL_PRIORITY: Record<FormlyRuntimeLogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

@Injectable({
  providedIn: 'root',
})
export class FormlyRuntimeLoggerService {
  private readonly sensitiveKeyPattern = /(password|token|secret|authorization|cookie|csrf|credential|session)/i;

  constructor(private readonly configService: ConfigService) {}

  error(message: string, context?: unknown, category = 'formly-form-utils'): void {
    this.write('error', message, context, category);
  }

  warn(message: string, context?: unknown, category = 'formly-form-utils'): void {
    this.write('warn', message, context, category);
  }

  info(message: string, context?: unknown, category = 'formly-form-utils'): void {
    this.write('info', message, context, category);
  }

  debug(message: string, context?: unknown, category = 'formly-form-utils'): void {
    this.write('debug', message, context, category);
  }

  private write(level: Exclude<FormlyRuntimeLogLevel, 'silent'>, message: string, context?: unknown, category = 'formly-form-utils'): void {
    if (!this.canLog(level)) {
      return;
    }

    const configuredLogger = this.configService.getRuntimeConfig().logger;
    const sanitizedContext = this.sanitizeContext(context);
    const formattedMessage = `[${category}] ${message}`;
    const method = this.resolveLoggerMethod(configuredLogger, level);

    if (sanitizedContext === undefined) {
      method(formattedMessage);
      return;
    }

    method(formattedMessage, sanitizedContext);
  }

  private canLog(level: FormlyRuntimeLogLevel): boolean {
    const configuredLevel = this.configService.getRuntimeConfig().logLevel ?? 'warn';
    return LOG_LEVEL_PRIORITY[configuredLevel] >= LOG_LEVEL_PRIORITY[level];
  }

  private resolveLoggerMethod(logger: FormlyRuntimeLogger | undefined, level: Exclude<FormlyRuntimeLogLevel, 'silent'>): (...args: unknown[]) => void {
    const configuredMethod = logger?.[level];
    if (configuredMethod) {
      return configuredMethod.bind(logger);
    }
    return level === 'debug' ? console.debug : console[level];
  }

  private sanitizeContext(value: unknown, depth = 0): unknown {
    if (value === undefined || value === null) {
      return value;
    }

    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
      };
    }

    if (depth > 4) {
      return '[MaxDepth]';
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeContext(item, depth + 1));
    }

    if (typeof value === 'object') {
      const sanitized: Record<string, unknown> = {};
      Object.entries(value as Record<string, unknown>).forEach(([key, entryValue]) => {
        sanitized[key] = this.sensitiveKeyPattern.test(key)
          ? '[REDACTED]'
          : this.sanitizeContext(entryValue, depth + 1);
      });
      return sanitized;
    }

    return value;
  }
}
