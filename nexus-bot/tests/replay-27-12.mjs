import assert from 'node:assert/strict';
import {createReadStream,readdirSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {SeatView} from '../src/main/js/seat-view.mjs';
import {seatPrompt} from '../src/main/js/seat-prompt.mjs';
import {decisionFromPrompt} from '../src/main/js/decision-contract.mjs';
import {decisionCommand} from '../src/main/js/decision-answer.mjs';
import {chooseMana,paymentOptions} from '../src/main/js/mana-choice.mjs';
import {landTaxAnswer} from '../src/main/js/forced-decision-answer.mjs';
import {createBlockGuard} from '../src/main/js/block-guard.mjs';

const logs = new URL('../logs/',import.meta.url);
const cases = [
  ['2026-12-27T23-24-28.397Z-10576',[[2,711],[2,712],[2,749],[2,780],[2,792],[2,834],[2,859],[2,886],[1,1259],[1,1333],[1,1469]]],
  ['2026-12-27T22-21-40.041Z-26352',[[1,411],[1,624],[1,836],[1,1187],[1,1188],[1,1189],[1,1622]]],
  ['2026-12-27T21-16-38.905Z-32336',[[3,101]]],
];
for (const [file,questions] of cases) {
  const pending = new Set(questions.map(([b,q])=>b+'-'+q));
  const path = file+'.jsonl';
  assert.ok(readdirSync(logs).includes(path),'Log local ausente — '+path);
  for await (const line of createInterface({input:createReadStream(new URL(path,logs))})) {
    if (!line.slice(0,70).includes('"type":"bridge_event"')) continue;
    if (!questions.some(([,q])=>line.slice(0,200).includes('"messageId":'+q+','))) continue;
    const {event,bot} = JSON.parse(line);
    const id = event.messageId;
    const key = bot+'-'+id;
    if (!pending.delete(key)) continue;
    const seat = new SeatView(event.objectId);
    seat.update(event);
    const view = seat.snapshot;
    const prompt = seatPrompt(event,view);
    prompt.data.gameView = {...view,canPlayObjects:prompt.canPlayObjects};
    const decision = decisionFromPrompt(prompt);
    if ([411,624,836,1187,1188,1189].includes(id)) {
      const answer=landTaxAnswer(prompt,decision);
      assert.equal(decisionCommand(decision,answer).action,'sendPlayerUUID');
    } else if ([101,1469].includes(id)) {
      assert.equal(prompt.data.priorityOptionsPartial,true);
      assert.ok(decision.alternatives.length > 1);
    } else if (id===1622) {
      const answer = createBlockGuard()(view,decision,e=>{
        assert.equal(e.life,3);
        assert.equal(e.unblockedPower,13);
      });
      const cmd=decisionCommand(decision,answer);
      assert.equal(view.players.flatMap(p=>p.battlefield).find(c=>c.id===cmd.args.value).name,'Angel of Invention');
    } else if ([1259,1333].includes(id)) {
      assert.equal(decisionCommand(decision,{key:decision.key,alternativeId:'special'}).args.value,'special');
    } else if (id===712) {
      assert.equal(paymentOptions(prompt,decision).length,0);
    } else {
      const answer=chooseMana(prompt,decision);
      const cmd=decisionCommand(decision,answer);
      const name=view.players.flatMap(p=>p.battlefield).find(c=>c.id===cmd.args.value).name;
      assert.ok(['Darkwater Catacombs','Dimir Signet'].includes(name),String(id)+' '+name);
    }
    console.log(file,bot,id,'OK');
    if (!pending.size) break;
  }
  assert.equal(pending.size,0);
}

