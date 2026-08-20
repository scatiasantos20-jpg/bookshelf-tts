import express from 'express'
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'

const app = express()
app.use(express.json({ limit: '1mb' }))

const API_KEY = process.env.TTS_API_KEY
if (!API_KEY) {
  console.warn('[aviso] TTS_API_KEY não definida — o serviço vai aceitar pedidos sem autenticação')
}

app.get('/health', (_req, res) => {
  res.json({ ok: true })
})

app.post('/synthesize', async (req, res) => {
  if (API_KEY && req.header('x-api-key') !== API_KEY) {
    res.status(401).json({ error: 'unauthorized' })
    return
  }

  const { text, voice, rate } = req.body as { text?: string; voice?: string; rate?: number }
  if (!text || !voice) {
    res.status(400).json({ error: 'missing_fields' })
    return
  }

  try {
    const tts = new MsEdgeTTS()
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
      sentenceBoundaryEnabled: true
    })
    const { audioStream, metadataStream } = tts.toStream(text, { rate: rate ?? 1 })

    const audioChunks: Buffer[] = []
    const sentences: { text: string; offsetMs: number; durationMs: number }[] = []

    const readAudio = (async () => {
      try {
        for await (const chunk of audioStream) {
          audioChunks.push(chunk as Buffer)
        }
      } catch (err) {
        console.error('[readAudio] falhou:', err)
        throw err
      }
    })()

    const readMetadata = (async () => {
      if (!metadataStream) return
      try {
        for await (const chunk of metadataStream) {
          try {
            const parsed = JSON.parse((chunk as Buffer).toString('utf-8'))
            for (const item of parsed.Metadata ?? []) {
              if (item.Type === 'SentenceBoundary') {
                sentences.push({
                  text: item.Data.text.Text,
                  offsetMs: Math.round(item.Data.Offset / 10000),
                  durationMs: Math.round(item.Data.Duration / 10000)
                })
              }
            }
          } catch {
            // ignora fragmentos de metadata incompletos
          }
        }
      } catch {
        // o msedge-tts nunca fecha corretamente o stream de metadata (só o de
        // áudio) — a frase "premature close" é esperada aqui; os metadados já
        // recebidos até este ponto continuam válidos, por isso ignoramos.
      }
    })()

    await Promise.all([readAudio, readMetadata])

    res.json({
      audio: Buffer.concat(audioChunks).toString('base64'),
      sentences
    })
  } catch (err) {
    console.error('[synthesize] falhou:', err)
    res.status(502).json({ error: 'tts_failed' })
  }
})

const port = process.env.PORT ? Number(process.env.PORT) : 8787
app.listen(port, () => {
  console.log(`tts-service a correr na porta ${port}`)
})
