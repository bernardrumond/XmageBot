import WebSocket from 'ws';
import { addAbortListener } from 'node:events';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';

export class ChatGPTMatchSocket {
  #access; #factory; #socket; #previous; #candidate; #count = 0; #state;
  constructor(access, factory = (url, options) => new WebSocket(url, options)) { this.#access = access; this.#factory = factory; }
  commit() { if (this.#candidate) { this.#previous = this.#candidate.id; this.#state = this.#candidate.state; this.#count++; } this.#candidate = undefined; }
  close() { this.#socket?.terminate(); this.#socket = undefined; this.#candidate = undefined; this.#count = 0; this.#previous = undefined; this.#state = undefined; }
  async request(config, signal) {
    if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
    if (this.#candidate) this.close();
    this.#candidate = undefined;
    if (this.#count >= 6) this.close();
    if (!this.#socket) {
      this.#access.checkUsage();
      const token = await this.#access.getToken(signal);
      if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
      const socket = this.#factory('wss://api.openai.com/v1/responses', { headers: { Authorization: 'Bearer ' + token },
        handshakeTimeout: 10000, maxPayload: 1048576 });
      socket.on('error', () => {});
      this.#socket = socket;
      try {
        await new Promise((resolve, reject) => {
          let abort;
          const finish = error => { abort?.[Symbol.dispose](); socket.removeListener('open', opened); socket.removeListener('error', failed);
            if (error) reject(error); else resolve(); };
          const opened = () => finish();
          const failed = () => finish(new ChatGPTPlanError('unavailable'));
          socket.once('open', opened); socket.once('error', failed);
          if (signal) abort = addAbortListener(signal, () => finish(new ChatGPTPlanError('cancelled')));
        });
      } catch (error) { this.close(); throw error; }
    }
    const socket = this.#socket;
    const payload = { ...config, type: 'response.create' };
    delete payload.stream;
    let nextState;
    if (config.input?.[0]?.content?.[0]?.text) {
      const item = JSON.parse(config.input[0].content[0].text);
      nextState = item.context?.state;
      if (this.#previous && nextState && this.#state) {
        const delta = {};
        for (const k of new Set([...Object.keys(this.#state), ...Object.keys(nextState)])) {
          if (JSON.stringify(this.#state[k]) !== JSON.stringify(nextState[k]))
            delta[k] = Object.hasOwn(nextState,k) ? nextState[k] : null;
        }
        item.context.stateDelta = delta;
        delete item.context.state;
        if (item.context.match) {
          delete item.context.match.core;
          delete item.context.match.profile;
          delete item.context.match.fullGuide;
        }
        item.context.deltaInstruction = 'Apply stateDelta to the last confirmed full state. Each supplied field replaces the previous field in full. Null removes a field. Unmentioned fields remain unchanged.';
        payload.input = [{ role:'user', content:[{type:'input_text',text:JSON.stringify(item)}] }];
      }
    }
    if (this.#previous) payload.previous_response_id = this.#previous;
    return await new Promise((resolve,reject) => {
      let abort;
      const finish = (error,result) => {
        abort?.[Symbol.dispose](); socket.removeListener('message', message);
        socket.removeListener('error', fail); socket.removeListener('close', fail);
        if (error) { this.close(); reject(error); } else resolve(result);
      };
      const fail = () => finish(new ChatGPTPlanError('unavailable'));
      const message = bytes => {
        let event;
        try { event = JSON.parse(bytes.toString()); } catch { return finish(new ChatGPTPlanError('invalid_response')); }
        if (event.type === 'response.completed') {
          if (typeof event.response?.id !== 'string') return finish(new ChatGPTPlanError('invalid_response'));
          this.#candidate = { id: event.response.id, state: nextState };
          return finish(null,event.response);
        }
        if (['response.failed','response.incomplete','response.cancelled','error'].includes(event.type)) {
          const code = event.response?.error?.code ?? event.error?.code;
          if (code === 'subscription_sharing_usage_limit_exceeded') {
            this.#access.blockUsage('quota_exhausted');
            return finish(new ChatGPTPlanError('quota_exhausted'));
          }
          return finish(new ChatGPTPlanError('unavailable'));
        }
      };
      socket.on('message',message); socket.once('error',fail); socket.once('close',fail);
      if (signal) abort = addAbortListener(signal, () => finish(new ChatGPTPlanError('cancelled')));
      try { socket.send(JSON.stringify(payload)); } catch { fail(); }
    });
  }
}
