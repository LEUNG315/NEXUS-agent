const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';
const MAX_BATCH_SIZE = 20;

export interface EmbedderConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

interface EmbeddingApiResponse {
  data: Array<{ embedding: number[]; index: number }>;
  usage: { prompt_tokens: number; total_tokens: number };
}

/**
 * Generates text embeddings using the OpenAI embeddings API.
 * Supports configurable base URL and API key for compatibility with
 * OpenAI-compatible providers.
 */
export class Embedder {
  private apiKey: string;
  private baseUrl: string;
  private model: string;

  constructor(config: EmbedderConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl ?? 'https://api.openai.com/v1';
    this.model = config.model ?? DEFAULT_EMBEDDING_MODEL;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];

    const results: Float32Array[] = [];

    // Batch requests to stay within API limits
    for (let i = 0; i < texts.length; i += MAX_BATCH_SIZE) {
      const batch = texts.slice(i, i + MAX_BATCH_SIZE);
      const batchResults = await this.embedBatch(batch);
      results.push(...batchResults);
    }

    return results;
  }

  async embedSingle(text: string): Promise<Float32Array> {
    const results = await this.embed([text]);
    return results[0];
  }

  private async embedBatch(texts: string[]): Promise<Float32Array[]> {
    const url = `${this.baseUrl}/embeddings`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        input: texts,
        encoding_format: 'float',
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(
        `Embedding API error (${response.status}): ${errorText}`,
      );
    }

    const json = (await response.json()) as EmbeddingApiResponse;

    // Return embeddings in the same order as input
    const sorted = [...json.data].sort((a, b) => a.index - b.index);
    return sorted.map((item) => new Float32Array(item.embedding));
  }
}
