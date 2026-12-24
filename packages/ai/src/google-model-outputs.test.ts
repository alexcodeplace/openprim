// What a Google model outputs and whether it takes a system instruction (classifyGoogleModel), and listModels' filter.
// models.list has no output-modality field, so the adapter reads the model id, display name and description by rules
// (tokens and families), never a list of model names: best effort, and a model it has no evidence for is unknown on both
// counts, which a strict match ({ output: 'text', systemInstruction: 'yes' }) excludes. Ids below are from Google's model list
// as published in 2026.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyGoogleModel, google, type GoogleGenAIClient } from './google.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const text = { output: 'text', systemInstruction: 'yes' }
const unknown = { output: 'unknown', systemInstruction: 'unknown' }

describe('classifyGoogleModel', () => {
  it.each([
    'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-3.1-pro-preview',
    'gemini-3-flash-preview', 'gemini-2.5-flash-preview-09-2025', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-2.0-flash-001',
    'learnlm-2.0-flash-experimental', 'gemini-2.0-flash-thinking-exp-01-21',
  ])('%s is a text model that takes a system instruction', (id) => {
    expect(classifyGoogleModel({ id })).toEqual(text)
  })

  it.each([
    ['gemini-2.5-flash-preview-tts', 'a -tts suffix'],
    ['gemini-3.1-flash-tts-preview', 'a tts token'],
    ['gemini-2.5-flash-native-audio-preview-12-2025', 'native-audio'],
    ['gemini-2.5-flash-exp-native-audio-thinking-dialog', 'native-audio'],
    ['gemini-live-2.5-flash-preview', 'live'],
    ['gemini-3.1-flash-live-preview', 'live'],
    ['gemini-4-live-translate', 'live'],
    ['lyria-3-pro-preview', 'the lyria family (music)'],
  ])('%s outputs audio (%s)', (id) => {
    expect(classifyGoogleModel({ id }).output).toBe('audio')
  })

  it.each([
    ['gemini-2.5-flash-image', 'an image token'],
    ['gemini-2.5-flash-image-preview', 'an image token'],
    ['gemini-3-pro-image-preview', 'an image token'],
    ['gemini-2.0-flash-preview-image-generation', 'image-generation'],
    ['gemini-2.0-flash-exp-image-generation', 'image-generation'],
    ['nano-banana-pro-preview', 'the nano-banana family'],
    ['gemini-nano-banana-3', 'the nano-banana family'],
    ['imagen-4.0-generate-001', 'the imagen family'],
  ])('%s outputs images (%s)', (id) => {
    expect(classifyGoogleModel({ id }).output).toBe('image')
  })

  it.each([
    ['gemini-robotics-er-1.5-preview', 'robotics'],
    ['gemini-2.5-computer-use-preview-10-2025', 'computer-use'],
    ['veo-3.0-generate-001', 'the veo family (video)'],
    ['gemini-omni-1.2-flash', 'the omni family (video)'],
    ['genie-4', 'the genie family (worlds)'],
    ['gemini-embedding-001', 'embedding'],
    ['gemini-3.5-transcribe', 'transcribe (speech in, transcript out)'],
    ['deep-research-preview-04-2026', 'deep-research (an agent)'],
    ['gemini-decision-1', 'decision (yes/no, choice and score answers, not text)'],
  ])('%s is other (%s)', (id) => {
    expect(classifyGoogleModel({ id }).output).toBe('other')
  })

  it('the Gemma family is text that refuses a system instruction', () => {
    for (const id of ['gemma-3-27b-it', 'gemma-3n-e4b-it', 'gemma-3-1b-it', 'gemma-4-31b-it']) {
      expect(classifyGoogleModel({ id })).toEqual({ output: 'text', systemInstruction: 'no' })
    }
  })

  it('a model with no evidence is unknown on both counts, never text that takes a system instruction', () => {
    for (const id of ['antigravity-preview-09-2026', 'fixture-text', 'aqa', 'model-x-2']) {
      expect(classifyGoogleModel({ id })).toEqual(unknown)
    }
    expect(classifyGoogleModel({ id: 'fixture-plain', displayName: 'Fixture plain', description: 'A new model.' })).toEqual(unknown)
  })

  it('a description that names text output is evidence for text, not for a system instruction', () => {
    expect(classifyGoogleModel({ id: 'fixture-t', description: 'A large language model for text generation.' })).toEqual({ output: 'text', systemInstruction: 'unknown' })
  })

  it('non-text models: what they output is known, whether they take a system instruction is not', () => {
    expect(classifyGoogleModel({ id: 'gemini-2.5-flash-preview-tts' })).toEqual({ output: 'audio', systemInstruction: 'unknown' })
    expect(classifyGoogleModel({ id: 'gemini-2.5-flash-image' })).toEqual({ output: 'image', systemInstruction: 'unknown' })
  })

  it('reads tokens, never substrings', () => {
    // "imagine", "latest" and "geminis" hold no image, live or gemini token; "gemmaology" and "attest" no gemma or tts token.
    for (const id of ['gemini-imagine-1', 'gemini-pro-latest']) expect(classifyGoogleModel({ id })).toEqual(text)
    for (const id of ['deliver-2', 'oliver-flash', 'gemmaology-1', 'attest-1', 'geminis-1']) expect(classifyGoogleModel({ id })).toEqual(unknown)
  })

  it('the display name is read with the same rules', () => {
    expect(classifyGoogleModel({ id: 'fixture-a', displayName: 'Gemini 2.5 Flash Preview TTS' }).output).toBe('audio')
    expect(classifyGoogleModel({ id: 'fixture-b', displayName: 'Nano Banana Pro' }).output).toBe('image')
    expect(classifyGoogleModel({ id: 'fixture-c', displayName: 'Gemini 2.5 Flash Image' }).output).toBe('image')
    expect(classifyGoogleModel({ id: 'fixture-d', displayName: 'Gemma 3 27B' })).toEqual({ output: 'text', systemInstruction: 'no' })
    expect(classifyGoogleModel({ id: 'fixture-e', displayName: 'Gemini 2.5 Flash' })).toEqual(text)
  })

  it('a description counts only when it names what the model outputs, not what it accepts', () => {
    expect(classifyGoogleModel({ id: 'fixture-e', description: 'Gemini 3 Pro Image Preview' }).output).toBe('image')
    expect(classifyGoogleModel({ id: 'fixture-f', description: 'Our model for image generation and editing.' }).output).toBe('image')
    expect(classifyGoogleModel({ id: 'fixture-g', description: 'Text-to-speech with controllable style.' }).output).toBe('audio')
    expect(classifyGoogleModel({ id: 'fixture-h', description: 'A native audio model for live dialog.' }).output).toBe('audio')
    for (const description of [
      'Our mid-size multimodal model that understands text, images, audio and video, with up to 1 million tokens.',
      'Accepts image input and answers in text.',
      'Released for live production use.',
    ]) {
      expect(classifyGoogleModel({ id: 'gemini-2.5-flash', description })).toEqual(text)
    }
  })

  it('reads only the first 2000 characters of a description, as the list does', () => {
    const long = 'x '.repeat(1000) + 'image generation'
    expect(classifyGoogleModel({ id: 'gemini-long', description: long })).toEqual(text)
    expect(classifyGoogleModel({ id: 'gemini-long', description: 'x '.repeat(990) + 'image generation' }).output).toBe('image')
  })
})

const entry = (id: string, displayName?: string, description?: string, methods = ['generateContent', 'countTokens']) => ({
  name: 'models/' + id, ...(displayName === undefined ? {} : { displayName }), ...(description === undefined ? {} : { description }),
  supportedGenerationMethods: methods,
})

const PAGE = { models: [
  entry('gemini-2.5-flash', 'Gemini 2.5 Flash', 'Stable mid-size multimodal model that understands text, images and audio.'),
  entry('gemini-2.5-flash-preview-tts', 'Gemini 2.5 Flash Preview TTS'),
  entry('gemini-2.5-flash-image', 'Nano Banana', 'Gemini 2.5 Flash Image'),
  entry('nano-banana-pro-preview', 'Nano Banana Pro', 'Gemini 3 Pro Image Preview'),
  entry('gemini-2.5-flash-native-audio-latest', 'Gemini 2.5 Flash Native Audio Latest'),
  entry('gemini-robotics-er-1.5-preview', 'Gemini Robotics-ER 1.5 Preview'),
  entry('gemini-2.5-computer-use-preview-10-2025', 'Gemini 2.5 Computer Use Preview 10-2025'),
  entry('gemma-3-27b-it', 'Gemma 3 27B'),
  entry('gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'),
  entry('antigravity-preview-09-2026', 'Antigravity Preview'),
  entry('gemini-embedding-001', 'Gemini Embedding 001', undefined, ['embedContent']),
] }

describe('listModels with output and system-instruction fields', () => {
  it('every model carries output and systemInstruction; the default list is unchanged otherwise', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(PAGE)))
    const models = await google('synthetic-key').listModels()
    expect(models.map(({ id, output, systemInstruction }) => [id, output, systemInstruction])).toEqual([
      ['gemini-2.5-flash', 'text', 'yes'],
      ['gemini-2.5-flash-preview-tts', 'audio', 'unknown'],
      ['gemini-2.5-flash-image', 'image', 'unknown'],
      ['nano-banana-pro-preview', 'image', 'unknown'],
      ['gemini-2.5-flash-native-audio-latest', 'audio', 'unknown'],
      ['gemini-robotics-er-1.5-preview', 'other', 'unknown'],
      ['gemini-2.5-computer-use-preview-10-2025', 'other', 'unknown'],
      ['gemma-3-27b-it', 'text', 'no'],
      ['gemini-3.1-pro-preview', 'text', 'yes'],
      ['antigravity-preview-09-2026', 'unknown', 'unknown'],
    ])
    expect(models[0]).toEqual({ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', capabilities: { generate: true }, output: 'text', systemInstruction: 'yes' })
  })

  it("the strict match { output: 'text', systemInstruction: 'yes' } keeps only known text models that take a system instruction; unknown is excluded", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(PAGE)))
    const models = await google('synthetic-key').listModels({ output: 'text', systemInstruction: 'yes' })
    expect(models.map((model) => model.id)).toEqual(['gemini-2.5-flash', 'gemini-3.1-pro-preview'])
  })

  it("{ output: 'text' } alone keeps Gemma; each field filters on its own", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(PAGE)))
    const adapter = google('synthetic-key')
    expect((await adapter.listModels({ output: 'text' })).map((model) => model.id)).toEqual(['gemini-2.5-flash', 'gemma-3-27b-it', 'gemini-3.1-pro-preview'])
    expect((await adapter.listModels({ output: 'image' })).map((model) => model.id)).toEqual(['gemini-2.5-flash-image', 'nano-banana-pro-preview'])
    expect((await adapter.listModels({ systemInstruction: 'no' })).map((model) => model.id)).toEqual(['gemma-3-27b-it'])
    expect((await adapter.listModels({ output: 'unknown' })).map((model) => model.id)).toEqual(['antigravity-preview-09-2026'])
    expect(await adapter.listModels({})).toHaveLength(10)
  })

  it('the list and the standalone classifier agree on a description longer than 2000 characters', async () => {
    for (const at of [990, 1000]) {
      const description = 'x '.repeat(at) + 'image generation'
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ models: [entry('gemini-long', 'Gemini Long', description)] })))
      const [listed] = await google('synthetic-key').listModels()
      const alone = classifyGoogleModel({ id: 'gemini-long', displayName: 'Gemini Long', description })
      expect({ output: listed!.output, systemInstruction: listed!.systemInstruction }).toEqual(alone)
      expect(alone.output).toBe(at === 990 ? 'image' : 'text')
    }
  })

  it('the filter applies to an injected client too, and first-wins deduplication runs before it', async () => {
    const list = vi.fn(async () => ({ models: [entry('fixture-same', 'Fixture TTS'), entry('fixture-same', 'Fixture text')] }))
    const client: GoogleGenAIClient = { models: { list, generateContent: vi.fn() } }
    expect(await google('k', { createClient: () => client }).listModels({ output: 'text' })).toEqual([])
  })
})
