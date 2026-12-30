import type {
  LlmResponse,
  SecurityCheckResponse,
  WebpageContent,
  ChatHistoryTurn,
  ChatAttachment,
  ScanSummary,
  SecuritySource,
} from '../types/securityTypes'
import type { AnalysisDetails } from '../types/analysisDetailsTypes'

const API_BASE_URL = 'http://127.0.0.1:8000/api/v1'

// The packaged app starts its local backend alongside the window, and on a cold boot the
// backend can take a while to load its classifier model before it listens on port 8000.
// Retry refused connections for a short while so requests sent during startup still succeed.
const CONNECT_RETRY_WINDOW_MS = 60_000
const CONNECT_RETRY_INTERVAL_MS = 500

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function waitBeforeRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function requestJson<TResponse>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<TResponse> {
  let response: Response | undefined
  const deadline = Date.now() + CONNECT_RETRY_WINDOW_MS

  while (!response) {
    try {
      response = await fetch(`${API_BASE_URL}${path}`, {
        headers: {
          'Content-Type': 'application/json',
          ...init?.headers,
        },
        ...init,
        signal,
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err
      if (Date.now() >= deadline) {
        console.warn('[backendApiClient] Local backend unreachable:', err)
        throw new Error(
          'Orbit could not reach its local service. Wait a few seconds and try again, or restart Orbit if the problem persists.',
          { cause: err },
        )
      }
      await waitBeforeRetry(CONNECT_RETRY_INTERVAL_MS, signal)
    }
  }

  if (!response.ok) {
    const errorText = await response.text()
    try {
      const parsed = JSON.parse(errorText)
      if (parsed.detail) throw new Error(parsed.detail)
      if (parsed.message) throw new Error(parsed.message)
    } catch (e) {
      if (e instanceof Error && e.message !== errorText) throw e
    }
    throw new Error(errorText || `Request failed with status ${response.status}`)
  }

  return response.json() as Promise<TResponse>
}


export function checkPrompt(prompt: string): Promise<SecurityCheckResponse> {
  return requestJson<SecurityCheckResponse>('/security/check-prompt', {
    method: 'POST',
    body: JSON.stringify({ prompt }),
  })
}

export function checkWebpage(content: WebpageContent, signal?: AbortSignal): Promise<SecurityCheckResponse> {
  return requestJson<SecurityCheckResponse>('/security/check-webpage', {
    method: 'POST',
    body: JSON.stringify(content),
  }, signal)
}

/** Sends a finished scan's output to the active provider for a plain-language summary. */
export function explainScan(
  source: SecuritySource,
  analysisDetails: AnalysisDetails,
  page?: Pick<WebpageContent, 'url' | 'page_title'>,
): Promise<ScanSummary> {
  return requestJson<ScanSummary>('/security/explain-scan', {
    method: 'POST',
    body: JSON.stringify({ source, url: page?.url, page_title: page?.page_title, analysis_details: analysisDetails }),
  })
}

export type ChatPageContext = {
  page_url?: string
  page_title?: string
  page_content?: string
}

export function chatWithLlm(
  prompt: string,
  pageContext?: ChatPageContext,
  history?: ChatHistoryTurn[],
  attachments?: ChatAttachment[],
): Promise<LlmResponse> {
  return requestJson<LlmResponse>('/llm/chat', {
    method: 'POST',
    body: JSON.stringify({
      prompt,
      page_url: pageContext?.page_url,
      page_title: pageContext?.page_title,
      page_content: pageContext?.page_content,
      history,
      attachments: attachments?.map((a) => ({
        name: a.name,
        type: a.type,
        data: a.data,
        isImage: a.isImage,
        size: a.size,
        textContent: a.textContent,
      })),
    }),
  })
}




