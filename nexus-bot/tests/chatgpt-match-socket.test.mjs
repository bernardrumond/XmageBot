import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ChatGPTMatchSocket } from '../src/main/js/chatgpt-match-socket.mjs';

test('continua apenas decisões aceitas, envia alterações e reconstrói depois de resposta não aceita', async () => {
  const sent = [], sockets = [];
  const access = { checkUsage(){}, async getToken(){ return 'fixture'; }, blockUsage(){} };
  const client = new ChatGPTMatchSocket(access, () => {
    const s = new EventEmitter();
    s.terminate = () => {};
    s.send = data => {
      const p = JSON.parse(data); sent.push(p);
      queueMicrotask(() => s.emit('message', Buffer.from(JSON.stringify({
        type:'response.completed', response:{id:'r'+sent.length,status:'completed',output:[]}
      }))));
    };
    sockets.push(s);
    queueMicrotask(() => s.emit('open'));
    return s;
  });
  const config = (turn, life) => ({store:false, stream:true,
    input:[{role:'user',content:[{type:'input_text',text:JSON.stringify({
      context:{state:{turn,players:[{life}],phase:'MAIN'},match:{core:{plano:'ramp'},profile:'ramp',reviews:[]}}
    })}]}]});
  await client.request(config(1,40)); client.commit();
  await client.request(config(2,35)); client.commit();
  const delta = JSON.parse(sent[1].input[0].content[0].text).context;
  assert.equal(sent[1].previous_response_id,'r1');
  assert.deepEqual(delta.stateDelta,{turn:2,players:[{life:35}]});
  assert.equal(delta.state,undefined);
  assert.equal(delta.match.core,undefined);
  await client.request(config(3,30));
  await client.request(config(4,25));
  assert.equal(sockets.length,2);
  assert.equal(sent[3].previous_response_id,undefined);
  assert.equal(JSON.parse(sent[3].input[0].content[0].text).context.state.turn,4);
  client.close();
});

test('reabre com visão completa e plano após seis decisões sem repetir o guia inicial',async()=>{
  const sent=[];
  const client=new ChatGPTMatchSocket({checkUsage(){},async getToken(){return 'test';}},()=>{
    const s=new EventEmitter();
    s.terminate=()=>{};
    s.send=raw=>{
      sent.push(JSON.parse(raw));
      queueMicrotask(()=>s.emit('message',JSON.stringify({type:'response.completed',response:{id:'r'+sent.length}})));
    };
    queueMicrotask(()=>s.emit('open'));
    return s;
  });
  for(let turn=1;turn<=7;turn++){
    const match=turn===1?{fullGuide:'estudo'}:{core:{plano:'ataque'},profile:'fichas'};
    await client.request({input:[{content:[{text:JSON.stringify({context:{state:{turn},match}})}]}]});
    client.commit();
  }
  assert.equal(sent[5].previous_response_id,'r5');
  assert.equal(sent[6].previous_response_id,undefined);
  const {context}=JSON.parse(sent[6].input[0].content[0].text);
  assert.equal(context.match.fullGuide,undefined);
  assert.equal(context.match.core.plano,'ataque');
  assert.equal(context.state.turn,7);
  client.close();
});
