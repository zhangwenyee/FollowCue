import type { ActiveProviderId } from '../shared/types';
import { GeminiProvider } from './geminiProvider';
import { OpenAIProvider } from './openaiProvider';
import type { LLMProvider } from './types';

const gemini = new GeminiProvider();
const openai = new OpenAIProvider();

export function getProvider(id: ActiveProviderId): LLMProvider {
  switch (id) {
    case 'gemini':
      return gemini;
    case 'openai':
      return openai;
  }
}
