import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

/**
 * A local stand-in for OpenAI's realtime transcription socket. It runs the event sequence the
 * real service does (session.created → session.update → session.updated, appends, commits,
 * committed, deltas, completed) and can misbehave in the ways the real one is documented to.
 */
export interface StandInBehaviour {
  /** The final transcript for the nth commit overall (1-based). */
  transcript: (turn: number) => string
  /** Send a delta as soon as audio for an item arrives, before it is committed. */
  deltasBeforeCommitted: boolean
  /** Send deltas that the final then corrects. */
  reviseDeltas: boolean
  /** Answer odd-numbered turns late, so later turns complete first. */
  outOfOrder: boolean
  /** Turns (1-based) whose transcription fails with a `...failed` event. */
  failTurns: number[]
  /** Turns whose commit is refused with an `error` event (as for a too-short buffer). */
  refuseTurns: number[]
  /** Refuse the session.update with an `error`. */
  refuseSession: string | null
  /** Turns at whose commit the connection drops, before anything is answered. */
  dropAtTurns: number[]
  /** Delay before each final. */
  finalDelayMs: number
  /** Refuse the upgrade with this HTTP status (e.g. 401 for a wrong key). */
  upgradeStatus: number | null
}

const DEFAULTS: StandInBehaviour = {
  transcript: (turn) => `turn ${turn}`,
  deltasBeforeCommitted: false,
  reviseDeltas: false,
  outOfOrder: false,
  failTurns: [],
  refuseTurns: [],
  refuseSession: null,
  dropAtTurns: [],
  finalDelayMs: 5,
  upgradeStatus: null,
}

export interface StandInConnection {
  url: string
  headers: Record<string, string | string[] | undefined>
  session: Record<string, unknown> | null
  /** 24 kHz samples appended. */
  appendedSamples: number
  commits: number
  received: string[]
}

export interface StandIn {
  baseUrl: string
  connections: StandInConnection[]
  behaviour: StandInBehaviour
  set(patch: Partial<StandInBehaviour>): void
  close(): Promise<void>
}

export async function startStandIn(patch: Partial<StandInBehaviour> = {}): Promise<StandIn> {
  const behaviour: StandInBehaviour = { ...DEFAULTS, ...patch }
  const connections: StandInConnection[] = []
  let turns = 0
  const sockets = new Set<WebSocket>()
  // The file endpoint too, so a provider test can check both.
  const server: Server = createServer((req, res) => {
    req.resume()
    if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ text: 'from the file endpoint' }))
      })
      return
    }
    res.writeHead(404).end()
  })
  const wss = new WebSocketServer({ noServer: true })

  server.on('upgrade', (req, socket, head) => {
    if (behaviour.upgradeStatus) {
      socket.end(`HTTP/1.1 ${behaviour.upgradeStatus} Refused\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      ws.on('close', () => sockets.delete(ws))
      const connection: StandInConnection = {
        url: req.url ?? '',
        headers: req.headers,
        session: null,
        appendedSamples: 0,
        commits: 0,
        received: [],
      }
      connections.push(connection)
      const send = (event: Record<string, unknown>): void => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event))
      }
      const delta = (item: string, text: string): void =>
        send({ type: 'conversation.item.input_audio_transcription.delta', item_id: item, content_index: 0, delta: text })
      let items = 0
      let openItem: string | null = null
      send({ type: 'session.created', session: { id: `sess_${connections.length}` } })

      ws.on('message', (data) => {
        const event = JSON.parse(data.toString()) as { type: string; audio?: string; session?: Record<string, unknown>; event_id?: unknown }
        connection.received.push(event.type)
        if (event.type === 'session.update') {
          if (behaviour.refuseSession) {
            send({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_value', message: behaviour.refuseSession } })
            return
          }
          connection.session = event.session ?? null
          send({ type: 'session.updated', session: event.session })
          return
        }
        if (event.type === 'input_audio_buffer.append') {
          connection.appendedSamples += Buffer.from(event.audio ?? '', 'base64').length / 2
          if (!openItem) {
            openItem = `item_${connections.length}_${++items}`
            if (behaviour.deltasBeforeCommitted) delta(openItem, behaviour.reviseDeltas ? 'draft' : 'hearing')
          }
          return
        }
        if (event.type !== 'input_audio_buffer.commit') return
        const turn = ++turns
        connection.commits++
        const item = openItem ?? `item_${connections.length}_${++items}`
        openItem = null
        if (behaviour.dropAtTurns.includes(turn)) {
          ws.terminate()
          return
        }
        if (behaviour.refuseTurns.includes(turn)) {
          // Like the service, the error names the client event that caused it.
          send({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              code: 'input_audio_buffer_commit_empty',
              message: 'buffer too small',
              event_id: typeof event.event_id === 'string' ? event.event_id : null,
            },
          })
          return
        }
        send({ type: 'input_audio_buffer.committed', item_id: item, previous_item_id: null })
        if (behaviour.failTurns.includes(turn)) {
          send({
            type: 'conversation.item.input_audio_transcription.failed',
            item_id: item,
            content_index: 0,
            error: { type: 'transcription_error', message: 'Audio could not be transcribed' },
          })
          return
        }
        const text = behaviour.transcript(turn)
        if (!behaviour.deltasBeforeCommitted) delta(item, behaviour.reviseDeltas ? 'draft' : text)
        const delay = behaviour.outOfOrder && turn % 2 === 1 ? behaviour.finalDelayMs + 80 : behaviour.finalDelayMs
        setTimeout(() => {
          if (behaviour.reviseDeltas) delta(item, ' words')
          send({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, content_index: 0, transcript: text })
        }, delay)
      })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    connections,
    behaviour,
    set: (next) => Object.assign(behaviour, next),
    close: async () => {
      for (const ws of sockets) ws.terminate()
      wss.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
