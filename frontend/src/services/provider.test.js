import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyBatch, detectProvider } from './ai'
import { OrganizerService } from './organizer'

describe('detectProvider', () => {
    it.each([
        ['AIzaSyLegacyGoogleKey'],
        ['AQ.Ab8RN6NewFormatGoogleKey'],
        ['  AQ.Ab8RN6PaddedGoogleKey  ']
    ])('routes Google AI Studio key %s to gemini', key => {
        expect(detectProvider(key)).toBe('gemini')
    })

    it.each([
        ['sk-or-v1-abc123'],
        ['sk-proj-openaiStyleKey'],
        ['  sk-or-v1-padded  ']
    ])('routes OpenRouter-style key %s to openrouter', key => {
        expect(detectProvider(key)).toBe('openrouter')
    })

    it('defaults to openrouter when no key is set', () => {
        expect(detectProvider('')).toBe('openrouter')
        expect(detectProvider(undefined)).toBe('openrouter')
    })
})

const bookmarks = [{ title: 'Example', url: 'https://example.com' }]
const schema = { categories: [{ name: 'Tech', sub_categories: ['Web'] }] }
const reply = JSON.stringify({ classified: [{ i: 0, category: 'Tech', sub_category: 'Web' }] })

describe('every supported key works with every model in the picker', () => {
    afterEach(() => vi.unstubAllGlobals())

    const models = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-helium']

    it.each(models.flatMap(m => ['AIzaSyKey', 'AQ.Ab8Key', '  AQ.Ab8Key\n'].map(k => [m, k])))('%s with Google key %j', async (model, key) => {
        const fetchMock = vi.fn(async () => ({
            ok: true, status: 200,
            json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: reply }] } }] })
        }))
        vi.stubGlobal('fetch', fetchMock)

        await classifyBatch(bookmarks, key, schema, `google/${model}`)

        const [url, { headers }] = fetchMock.mock.calls[0]
        expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`)
        expect(headers['x-goog-api-key']).toBe(key.trim())
    })

    it.each(models)('%s with an OpenRouter key', async (model) => {
        const fetchMock = vi.fn(async () => ({
            ok: true, status: 200,
            json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: reply } }] })
        }))
        vi.stubGlobal('fetch', fetchMock)

        await classifyBatch(bookmarks, ' sk-or-v1-key ', schema, `google/${model}`)

        const [url, { headers, body }] = fetchMock.mock.calls[0]
        expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
        expect(headers.Authorization).toBe('Bearer sk-or-v1-key')
        expect(JSON.parse(body).model).toBe(`google/${model}`)
    })
})

describe('a rejected key', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    // Error bodies as the live services return them (Google 400/401, OpenRouter 401).
    const google = (code, status, reason) => ({ error: { code, message: 'API key not valid. Please pass a valid API key.', status, details: [{ reason }] } })
    it.each([
        ['AIzaWrong', 400, google(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID'), /invalid or missing API key/],
        ['AQ.Wrong', 401, google(401, 'UNAUTHENTICATED', 'ACCESS_TOKEN_TYPE_UNSUPPORTED'), /invalid or missing API key/],
        ['AIzaBlocked', 403, google(403, 'PERMISSION_DENIED', 'API_KEY_SERVICE_BLOCKED'), /access denied for this API key/],
        ['sk-or-wrong', 401, { error: { message: 'User not found.', code: 401 } }, /invalid or missing API key/]
    ])('%s (HTTP %i) stops the run instead of filing everything under a default folder', async (key, status, body, message) => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status, text: async () => JSON.stringify(body) })))
        const onProgress = vi.fn()

        const organizer = new OrganizerService(key, ['Tech'], onProgress)

        await expect(organizer.start(bookmarks)).rejects.toThrow(message)
        expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({
            status: 'error', message: expect.stringMatching(/^Your API key was not accepted/)
        }))
    })
})
