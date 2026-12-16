// Windows enables --use-env-proxy for metadata services. Select the transport
// per music request, including redirects to CDN hosts chosen by the platform.
let directAgent
export async function fetchDirect(url, options) {
  if (!directAgent) {
    const { Agent } = await import('undici')
    directAgent ??= new Agent()
  }
  return fetch(url, { ...options, dispatcher: directAgent })
}

// Shared lyrics and credits adapters also contact unrelated services.
export function fetchMetadata(url, options) {
  const host = new URL(url).hostname
  return /(^|\.)(y\.qq\.com|music\.163\.com)$/.test(host)
    ? fetchDirect(url, options)
    : fetch(url, options)
}

// QQ login, search and playlist requests run in a separate process. Never
// mutate the player's environment, even while starting or restarting it.
export function directEnvironment(env) {
  const child = { NO_PROXY: '*' }
  for (const [key, value] of Object.entries(env)) {
    if (!/^(?:node_use_env_proxy|(?:npm_config_)?(?:(?:all|https?|no)_)?proxy)$/i.test(key)) child[key] = value
  }
  return child
}
