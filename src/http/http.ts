export type HttpRequestOptions = {
  headers?: Record<string, string>
  timeoutMs?: number
}

export type HttpResponse<T = unknown> = {
  status: number
  data: T
}

const request = async <T>(
  url: string,
  init: RequestInit,
  timeoutMs?: number
): Promise<HttpResponse<T>> => {
  const response = await fetch(url, {
    ...init,
    signal:
      timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`)
  }
  const data = (await response.json()) as T
  return { status: response.status, data }
}

const client = {
  get: <T = unknown>(
    url: string,
    options?: HttpRequestOptions
  ): Promise<HttpResponse<T>> =>
    request<T>(
      url,
      {
        method: 'GET',
        headers: options?.headers,
      },
      options?.timeoutMs
    ),
  post: <T = unknown>(
    url: string,
    body?: unknown,
    options?: HttpRequestOptions
  ): Promise<HttpResponse<T>> =>
    request<T>(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...options?.headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      options?.timeoutMs
    ),
}

export const http = () => client
