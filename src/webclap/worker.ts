import { execute, type Task, type Message } from './run'

function send(message: Message, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer })
}
self.onmessage = async (e: MessageEvent<Task>) => {
  try {
    const value = await execute(e.data, (fraction) => send({ type: 'progress', fraction }))
    const transfer: Transferable[] = 'pcm' in value ? value.pcm.channels.map((ch) => ch.buffer) : []
    send({ type: 'ok', value }, transfer)
  } catch (e) {
    send({
      type: 'failure',
      message: e instanceof Error ? e.message.slice(0, 320) : 'This plug-in could not be processed.',
    })
  }
}
