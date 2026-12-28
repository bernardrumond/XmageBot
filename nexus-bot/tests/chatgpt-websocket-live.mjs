import { preparedDeck, renderGuide } from '../src/main/js/deck-guide.mjs';
import { withChatGPTPlanSession } from '../src/main/js/chatgpt-plan-session.mjs';
import { ChatGPTPlanDecisionClient } from '../src/main/js/chatgpt-plan-decision-client.mjs';

const websocket = process.argv.includes('--websocket');
const guide = renderGuide(await preparedDeck(new URL('../decks/ezuri-elfos.txt', import.meta.url)));
await withChatGPTPlanSession(async chat => {
  const access = chat.useProfile(1,{includedUsageOnly:true});
  const client = new ChatGPTPlanDecisionClient({access,model:'gpt-6-luna',gameId:'synthetic',reasoningEffort:'low',websocket});
  try {
    for (let n=1;n<=3;n++) {
      const decision={key:{gameId:'synthetic',seatId:'p',revision:n,questionId:n},answer:'alternative',
        alternatives:[{id:'yes',kind:'boolean',value:true},{id:'no',kind:'boolean',value:false}]};
      const context={ match:{update:'action',active:['P1','P2'],self:'P1',...(n===1?{fullGuide:guide}:{profile:'Elfos aggro com ramp',core:{plano:'Acelerar e atacar'}}),reviews:[]}, state:{turn:n,players:[{seat:'P1',life:40},{seat:'P2',life:40}],stack:[]}, question:{message:n===1?'Keep a hand with three lands and several playable cards?':
        'An opponent presents a lethal threat. Save a removal spell for that threat instead of using it on a mana rock?' } };
      const start=performance.now();
      const result=await client.decide({decision,context,signal:AbortSignal.timeout(30000)});
      client.commit();
      console.log(JSON.stringify({n,answer:result.answer.alternativeId,ms:Math.round(performance.now()-start),usage:result.usage}));
    }
  } finally {client.close();}
});
