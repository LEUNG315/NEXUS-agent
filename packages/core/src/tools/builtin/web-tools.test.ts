import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { webFetchTool } from './web-fetch.js';
import { webSearchTool, setWebSearchConfigGetter } from './web-search.js';

// We need to mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Helper to create mock responses with the headers.get() method the tool now uses
function mockResponse(body: string, status = 200, statusText = 'OK', contentType = 'text/html') {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: { get: (name: string) => name === 'content-type' ? contentType : null },
    text: async () => body,
  };
}

describe('webFetchTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // --- Happy path ---

  it('fetches a URL and returns cleaned article text', async () => {
    mockFetch.mockResolvedValueOnce(mockResponse(
      '<html><head><title>Test</title></head><body>' +
      '<nav>Home About Contact</nav>' +
      '<article><h1>Test Article</h1>' +
      '<p>Scientists have discovered something remarkable in the deep ocean.</p>' +
      '<p>The discovery sheds new light on how marine life adapts to extreme pressure.</p>' +
      '<p>Researchers spent many years studying this phenomenon in great detail.</p>' +
      '</article>' +
      '<footer>Copyright 2025</footer></body></html>'
    ));

    const result = await webFetchTool.handler({ url: 'https://example.com' });

    expect(result.error).toBeUndefined();
    // Readability extracts article text, stripping nav/footer
    expect(result.output).toContain('Scientists');
    expect(result.output).toContain('discovery');
    expect(result.output).not.toContain('Home');
    expect(result.output).not.toContain('Copyright');
  });

  it('handles plain text HTTP responses', async () => {
    mockFetch.mockResolvedValueOnce(mockResponse('http response', 200, 'OK', 'text/plain'));

    const result = await webFetchTool.handler({ url: 'http://example.com' });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('http response');
  });

  it('handles JSON API responses', async () => {
    mockFetch.mockResolvedValueOnce(mockResponse('{"key": "value"}', 200, 'OK', 'application/json'));

    const result = await webFetchTool.handler({ url: 'https://api.example.com/data' });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('{"key": "value"}');
  });

  // --- Error paths ---

  it('returns an error when URL is missing', async () => {
    const result = await webFetchTool.handler({ url: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: url');
  });

  it('returns an error for invalid URLs', async () => {
    const result = await webFetchTool.handler({ url: 'not-a-valid-url' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Invalid URL');
  });

  it('rejects non-HTTP protocols (SSRF protection)', async () => {
    const result = await webFetchTool.handler({ url: 'ftp://files.example.com/data' });
    expect(result.output).toBe('');
    expect(result.error).toContain('SSRF protection');
  });

  it('rejects file:// protocol (SSRF protection)', async () => {
    const result = await webFetchTool.handler({ url: 'file:///etc/passwd' });
    expect(result.output).toBe('');
    expect(result.error).toContain('SSRF protection');
  });

  it('returns an error when HTTP response is not ok', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      text: async () => 'Not Found',
    });

    const result = await webFetchTool.handler({ url: 'https://example.com/missing' });

    expect(result.output).toBe('');
    expect(result.error).toContain('HTTP 404');
  });

  it('handles 500 server errors', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
    });

    const result = await webFetchTool.handler({ url: 'https://broken.example.com' });

    expect(result.output).toBe('');
    expect(result.error).toContain('HTTP 500');
  });

  // --- Edge cases ---

  it('handles fetch rejection (network error)', async () => {
    mockFetch.mockRejectedValueOnce(new Error('NetworkError: DNS lookup failed'));

    const result = await webFetchTool.handler({ url: 'https://nonexistent-domain.invalid' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Fetch failed');
    expect(result.error).toContain('DNS lookup failed');
  });

  it('handles AbortError as timeout', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    mockFetch.mockRejectedValueOnce(abortError);

    const result = await webFetchTool.handler({ url: 'https://slow.example.com' });

    expect(result.output).toBe('');
    expect(result.error).toContain('timed out');
  });

  it('truncates large text responses at 50KB', async () => {
    const largeBody = 'x'.repeat(200 * 1024); // 200 KB
    mockFetch.mockResolvedValueOnce(mockResponse(largeBody, 200, 'OK', 'text/plain'));

    const result = await webFetchTool.handler({ url: 'https://large.example.com' });

    // Output should be truncated to 50KB
    expect(result.output.length).toBeLessThanOrEqual(55_000);
    expect(result.output).toContain('Truncated');
  });
});

describe('webSearchTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    // Reset config between tests
    setWebSearchConfigGetter(() => null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // --- Not configured ---

  it('returns an error when search is not configured', async () => {
    setWebSearchConfigGetter(() => null);

    const result = await webSearchTool.handler({ query: 'test query' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Web search is not configured');
  });

  it('returns an error when API key is missing', async () => {
    setWebSearchConfigGetter(() => ({ apiKey: '', endpoint: 'https://api.example.com/search' }));

    const result = await webSearchTool.handler({ query: 'test query' });

    expect(result.output).toBe('');
    expect(result.error).toContain('API key is missing');
  });

  // --- Happy path ---

  it('returns search results on successful API call', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'test-api-key',
      endpoint: 'https://api.example.com/search',
    }));

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        results: [
          { title: 'Result 1', link: 'https://example.com/1', snippet: 'First result snippet' },
          { title: 'Result 2', link: 'https://example.com/2', snippet: 'Second result snippet' },
        ],
      }),
    });

    const result = await webSearchTool.handler({ query: 'test query' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.query).toBe('test query');
    expect(output.results).toHaveLength(2);
    expect(output.results[0].title).toBe('Result 1');
    expect(output.results[1].url).toBe('https://example.com/2');
    expect(output.total).toBe(2);
  });

  it('handles organic_results response shape (SerpAPI)', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'key',
      endpoint: 'https://serpapi.com/search',
    }));

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        organic_results: [
          { title: 'Org 1', link: 'https://a.com', snippet: 'snippet a' },
          { title: 'Org 2', link: 'https://b.com', snippet: 'snippet b' },
        ],
      }),
    });

    const result = await webSearchTool.handler({ query: 'something' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(2);
    expect(output.results[0].title).toBe('Org 1');
  });

  it('handles items response shape', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'key',
      endpoint: 'https://api.example.com/search',
    }));

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        items: [
          { title: 'Item 1', link: 'https://x.com', description: 'desc x' },
        ],
      }),
    });

    const result = await webSearchTool.handler({ query: 'query' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results[0].title).toBe('Item 1');
    expect(output.results[0].snippet).toBe('desc x');
  });

  // --- Error paths ---

  it('returns an error when query is missing', async () => {
    const result = await webSearchTool.handler({ query: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: query');
  });

  it('returns an error for invalid endpoint URL', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'key',
      endpoint: 'not-a-valid-url',
    }));

    const result = await webSearchTool.handler({ query: 'test' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Invalid search endpoint URL');
  });

  it('returns an error on HTTP failure', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'key',
      endpoint: 'https://api.example.com/search',
    }));

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
    });

    const result = await webSearchTool.handler({ query: 'test' });

    expect(result.output).toBe('');
    expect(result.error).toContain('HTTP 429');
  });

  it('returns an error on network failure', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'key',
      endpoint: 'https://api.example.com/search',
    }));

    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const result = await webSearchTool.handler({ query: 'test' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Web search failed');
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('caps results at 20 items', async () => {
    setWebSearchConfigGetter(() => ({
      apiKey: 'key',
      endpoint: 'https://api.example.com/search',
    }));

    const manyResults = Array.from({ length: 30 }, (_, i) => ({
      title: `Result ${i}`,
      link: `https://example.com/${i}`,
      snippet: `Snippet ${i}`,
    }));

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ results: manyResults }),
    });

    const result = await webSearchTool.handler({ query: 'many results' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(20);
    expect(output.total).toBe(20);
  });
});
