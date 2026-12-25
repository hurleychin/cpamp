import { describe, expect, it } from 'vitest';
import { resolveAnalyticsEntityIcon } from './entityIcons';

describe('resolveAnalyticsEntityIcon', () => {
  it('differentiates provider gateways from model families by context kind', () => {
    const azureProvider = resolveAnalyticsEntityIcon(['azure-openai'], 'light', 'provider');
    const openaiModelLight = resolveAnalyticsEntityIcon(['gpt-5.2'], 'light', 'model');
    const openaiModelDark = resolveAnalyticsEntityIcon(['gpt-5.2'], 'dark', 'model');

    expect(azureProvider).toBeTruthy();
    expect(openaiModelLight).toBeTruthy();
    expect(openaiModelDark).toBeTruthy();
    expect(azureProvider).not.toBe(openaiModelLight);
    expect(openaiModelLight).not.toBe(openaiModelDark);
  });

  it('covers major gateways, models, and coding clients with light/dark variants', () => {
    const openrouterLight = resolveAnalyticsEntityIcon(['openrouter'], 'light', 'provider');
    const openrouterDark = resolveAnalyticsEntityIcon(['openrouter'], 'dark', 'provider');
    expect(openrouterLight).toBeTruthy();
    expect(openrouterDark).toBeTruthy();
    expect(openrouterLight).not.toBe(openrouterDark);

    expect(resolveAnalyticsEntityIcon(['bedrock'], 'light', 'provider')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['vertex'], 'light', 'provider')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['anthropic'], 'light', 'provider')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['mistral-large'], 'light', 'model')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['doubao-pro-32k'], 'light', 'model')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['qwen-max'], 'light', 'model')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['deepseek-r1'], 'light', 'model')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['claude-code'], 'light', 'client')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['cursor'], 'dark', 'client')).toBeTruthy();
    expect(resolveAnalyticsEntityIcon(['completely-unknown-vendor'], 'light', 'model')).toBeNull();
  });
});
