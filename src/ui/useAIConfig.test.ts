import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAIConfig } from './useAIConfig'

vi.mock('../ai/providerCatalog.generated', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ai/providerCatalog.generated')>()
  const providers = actual.PROVIDER_CATALOG.map(p => p.key !== 'deepseek' ? p : {
    ...p,
    defaultModel: 'fixture-default',
    models: [{ id: 'fixture-first', name: 'First' }, { id: 'fixture-default', name: 'Default' }],
  })
  return { ...actual, PROVIDER_CATALOG: providers, findProvider: (key: string) => providers.find(p => p.key === key) }
})

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null })
})
afterEach(() => vi.unstubAllGlobals())

function SettingsProbe() {
  const { model, thinkingLevel, baseURL } = useAIConfig()
  return createElement('output', null, [model, thinkingLevel, baseURL].join('|'))
}

describe('AI settings consume the catalog without replacing saved user choices', () => {
  it('starts on a changed catalog default, not on the first catalog row', () => {
    const html = renderToStaticMarkup(createElement(SettingsProbe))
    expect(html).toContain('fixture-default|off|')
    expect(html).not.toContain('fixture-first')
  })

  it('keeps a legacy custom model, endpoint and thinking selection after a catalog change', () => {
    store.set('tl.config', JSON.stringify({
      provider: 'openai', presetId: 'deepseek', baseURL: 'https://example.test/v1',
      apiKey: 'test', model: 'legacy-manual-model', thinkingLevel: 'medium',
    }))
    expect(renderToStaticMarkup(createElement(SettingsProbe))).toContain(
      'legacy-manual-model|medium|https://example.test/v1',
    )
  })
})
