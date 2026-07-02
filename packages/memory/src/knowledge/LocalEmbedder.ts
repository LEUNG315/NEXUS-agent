let pipeline: unknown = null;

interface TransformersPipeline {
  (texts: string[], options: { pooling: string; normalize: boolean }): Promise<{ data: Float32Array }[]>;
}

/**
 * Generates text embeddings locally using @xenova/transformers.
 * Uses the all-MiniLM-L6-v2 model (384 dimensions) via a singleton
 * pipeline to avoid reloading the model on each call.
 *
 * Falls back with a clear error if @xenova/transformers is not installed.
 */
export class LocalEmbedder {
  private model: string;

  constructor(model?: string) {
    this.model = model ?? 'Xenova/all-MiniLM-L6-v2';
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];

    const pipe = await this.getPipeline();
    const results: Float32Array[] = [];

    // Process in batches to avoid memory pressure
    const batchSize = 32;
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize);
      const output = await pipe(batch, { pooling: 'mean', normalize: true });
      for (const item of output) {
        results.push(item.data);
      }
    }

    return results;
  }

  async embedSingle(text: string): Promise<Float32Array> {
    const results = await this.embed([text]);
    return results[0];
  }

  private async getPipeline(): Promise<TransformersPipeline> {
    if (pipeline) return pipeline as TransformersPipeline;

    let env: { localModelPath?: string; allowRemoteModels?: boolean };
    let transformersPipeline: any;

    try {
      const mod = await import('@xenova/transformers');
      env = mod.env;
      transformersPipeline = mod.pipeline;
    } catch {
      throw new Error(
        '@xenova/transformers is not installed. Install it with:\n' +
          '  npm install @xenova/transformers\n' +
          'or use API mode: createEmbedder("api", { apiKey: "..." })',
      );
    }

    // Allow downloading models from Hugging Face
    env.allowRemoteModels = true;

    console.log(`[LocalEmbedder] Loading embedding model "${this.model}"...`);

    const pipe = await (transformersPipeline as any)('feature-extraction', this.model, {
      progress_callback: (progress: { status: string; name?: string; progress?: number }) => {
        if (progress.status === 'progress' && progress.progress !== undefined) {
          const pct = (progress.progress * 100).toFixed(1);
          process.stderr.write(`\r[LocalEmbedder] Downloading ${progress.name ?? 'model'}: ${pct}%`);
        } else if (progress.status === 'done') {
          process.stderr.write('\n');
        }
      },
    });

    pipeline = pipe;

    console.log(`[LocalEmbedder] Model "${this.model}" loaded.`);
    return pipe as TransformersPipeline;
  }
}
