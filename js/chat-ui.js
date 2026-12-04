import { CHAT_ENDPOINT } from './chat-config.js';
import { sendChat } from './chat-client.js';
import { INTERESTS, formatWhen, displayLocation, isUpcoming, audience } from './engine.js';
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
export function createChat({getContext,openDetail,savePreferences}) {
  const dialog=el('dialog',null,'chat-dialog'); dialog.setAttribute('aria-labelledby','chat-heading');
  const header=el('header'), heading=el('h2','Ask the Bulletin'); heading.id='chat-heading';
  const close=el('button','Close');close.type='button';close.onclick=()=>dialog.close();header.append(heading,close);
  const notice=el('p','Private adult demo. Gemini receives your messages, recent conversation, and retrieved public event text. Google may use free-service content for product improvement and human review. Do not send personal or confidential information. History stays in memory until cleared.','chat-notice');
  const consentLabel=el('label'), consent=el('input');consent.type='checkbox';consentLabel.append(consent,document.createTextNode(' I am 18+, in the US, and agree to send this conversation to Gemini.'));
  const shareLabel=el('label'), share=el('input');share.type='checkbox';shareLabel.append(share,document.createTextNode(' Share my saved topic preferences (optional).'));
  const token=el('input');token.type='password';token.placeholder='Private demo access code';token.autocomplete='off';token.setAttribute('aria-label','Private demo access code');
  const log=el('div',null,'chat-log');log.setAttribute('role','log');log.setAttribute('aria-live','polite');log.setAttribute('aria-relevant','additions');
  const status=el('p',null,'chat-status');status.setAttribute('role','status');
  const form=el('form',null,'chat-form'), input=el('input');input.maxLength=700;input.placeholder='Ask about campus events…';input.setAttribute('aria-label','Message to the Bulletin');
  const send=el('button','Send');send.type='submit';form.append(input,send);
  const starters=el('div',null,'chat-starters');
  for(const phrase of ['AI talks this week','Free food tomorrow','Recommend workshops']){const b=el('button',phrase);b.type='button';b.onclick=()=>{input.value=phrase;input.focus();};starters.append(b);}
  const clear=el('button','Clear conversation');clear.type='button';
  const fallback=el('button','Browse the existing event board');fallback.type='button';fallback.onclick=()=>dialog.close();
  dialog.append(header,notice,consentLabel,shareLabel,token,starters,log,status,form,clear,fallback);document.body.append(dialog);
  let history=[],state={},controller=null,revision=0;
  const ready=()=>{const context=getContext();input.disabled=send.disabled=!CHAT_ENDPOINT || !context.ready || !consent.checked || !token.value || !!controller;status.textContent=controller?'Gemini is thinking…':!CHAT_ENDPOINT?'AI unavailable: gateway is not configured. Browse the event board for deterministic recommendations.':!context.ready?'Waiting for the event catalog.':'Gemini private demo • responses may be inaccurate';};
  consent.onchange=share.onchange=()=>{reset();ready();};token.oninput=ready;
  function reset(){revision++;controller?.abort();controller=null;history=[];state={};log.replaceChildren();ready();}
  clear.onclick=reset;
  function bubble(text,role){const node=el('div',text,`chat-bubble chat-${role}`);log.append(node);return node;}
  form.onsubmit=async event=>{
    event.preventDefault();if(event.isComposing || send.disabled || !input.value.trim())return;
    const message=input.value.trim(),context=getContext(),epoch=revision;
    bubble(message,'user');input.value='';controller=new AbortController();ready();
    const timeout=setTimeout(()=>controller?.abort(),90000);
    try{
      const result=await sendChat(CHAT_ENDPOINT,token.value,{message,history,preferences:share.checked?context.profile:{},state,consent:true},controller.signal);
      if(epoch!==revision)return;
      // Resolve every card from the local catalog. Never render model-generated metadata/HTML.
      const rows=result.event_ids.map(id=>context.events.find(e=>e.id===id));
      if(rows.some(e=>!e || audience(e) || !isUpcoming(e,new Date())))throw new Error('invalid_event');
      const node=bubble(result.message,'assistant');
      if(result.verification==='mock-test')node.prepend(el('strong','TEST TRANSPORT — no live Gemini request. '));
      rows.forEach((e,i)=>{const card=el('button',null,'chat-card');card.type='button';card.append(el('strong',`${i+1}. ${e.title}`),el('span',formatWhen(e)),el('span',displayLocation(e)));card.onclick=()=>{dialog.close();openDetail(e.id,()=>dialog.showModal());};node.append(card);});
      if(result.preference_proposal){const p=result.preference_proposal;
        if(!Array.isArray(p.interests)||p.interests.some(t=>!INTERESTS.includes(t))||!['daily','weekly','monthly'].includes(p.frequency))throw new Error('invalid_proposal');
        const confirm=el('button',`Confirm saved topics: ${p.interests.join(', ') || 'none'} (${p.frequency})`);confirm.type='button';confirm.onclick=async()=>{confirm.disabled=true;try{await savePreferences(p);confirm.textContent='Preferences saved by your confirmation';}catch{confirm.disabled=false;confirm.textContent='Could not save. Retry confirmation';}};node.append(confirm);
      }
      history=[...history,{role:'user',text:message},{role:'assistant',text:result.message.slice(0,700)}].slice(-8);state=result.state;
    }catch(error){if(epoch===revision)bubble(error.message==='quota_exhausted'?'AI demo quota reached. Try later or browse the event board.':'AI unavailable. Your saved preferences were not changed. Use the existing event board.','error');}
    finally{clearTimeout(timeout);if(epoch===revision){controller=null;ready();input.focus();log.scrollTop=log.scrollHeight;}}
  };
  return {open(){ready();dialog.showModal();(input.disabled?close:input).focus();},refresh:ready};
}
