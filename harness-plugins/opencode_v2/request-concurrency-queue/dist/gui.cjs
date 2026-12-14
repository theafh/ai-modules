"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const e=require("solid-js/web"),o=require("solid-js"),D=require("@opencode/plugin/gui"),ve=`
.request-concurrency-status {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 4px 12px;
  font-size: 12px;
  line-height: 1.45;
}

.request-concurrency-status-unavailable {
  padding: 8px 4px;
  font-style: italic;
  opacity: 0.65;
}

.request-concurrency-status-header,
.request-concurrency-status-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 4.5em 4em 5.5em 3.5em 3.5em;
  column-gap: 10px;
  align-items: baseline;
}

.request-concurrency-status-header {
  padding: 0 8px 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.55;
}

.request-concurrency-status-header > :not(:first-child) {
  text-align: right;
}

.request-concurrency-status-row {
  padding: 4px 8px;
  border-left: 2px solid transparent;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.06);
}

.request-concurrency-status-provider {
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.request-concurrency-status-active,
.request-concurrency-status-queued,
.request-concurrency-status-tokens,
.request-concurrency-status-utilization,
.request-concurrency-status-demand {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  text-align: right;
  white-space: nowrap;
}

.request-concurrency-status-max {
  font-weight: 400;
  opacity: 0.5;
}

.request-concurrency-subagents {
  display: flex;
  gap: 8px;
  align-items: baseline;
  margin-top: 6px;
  padding: 4px 8px;
  border-left: 2px solid transparent;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.06);
}

.request-concurrency-subagents-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.55;
}

.request-concurrency-subagents-count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.request-concurrency-feed {
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 36em;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(127, 127, 127, 0.25);
  overflow-y: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.request-concurrency-feed-title {
  padding: 0 4px 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.55;
}

.request-concurrency-feed-row {
  display: grid;
  grid-template-columns: auto 5em minmax(0, max-content) minmax(0, max-content) minmax(0, max-content) minmax(0, 1fr) auto;
  column-gap: 8px;
  align-items: baseline;
  padding: 2px 4px;
  border-radius: 3px;
}

.request-concurrency-feed-time {
  font-variant-numeric: tabular-nums;
  opacity: 0.6;
}

.request-concurrency-feed-kind {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-align: right;
  text-transform: uppercase;
}

.request-concurrency-feed-kind.is-acquired {
  color: #4ade80;
}

.request-concurrency-feed-kind.is-queued {
  color: #fbbf24;
}

.request-concurrency-feed-kind.is-released {
  opacity: 0.55;
}

.request-concurrency-feed-kind.is-dequeued {
  color: #60a5fa;
}

.request-concurrency-feed-provider,
.request-concurrency-feed-session {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.request-concurrency-feed-agent {
  white-space: nowrap;
  opacity: 0.7;
}

.request-concurrency-feed-reason {
  white-space: nowrap;
  color: #fbbf24;
}

.request-concurrency-feed-session {
  display: flex;
  opacity: 0.75;
}

.request-concurrency-feed-session-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.request-concurrency-feed-session-meta {
  flex: none;
  white-space: nowrap;
  opacity: 0.7;
}

.request-concurrency-feed-counts {
  text-align: right;
  white-space: nowrap;
  opacity: 0.75;
}

.request-concurrency-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-top: 1px solid rgba(127, 127, 127, 0.25);
  background: rgba(127, 127, 127, 0.06);
  color: inherit;
  font: inherit;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.request-concurrency-bar:hover {
  background: rgba(127, 127, 127, 0.12);
}

.request-concurrency-bar:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}

.request-concurrency-bar::after {
  content: "›";
  margin-left: auto;
  font-size: 14px;
  line-height: 1;
  opacity: 0.4;
}

.request-concurrency-bar-label {
  flex: none;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.request-concurrency-bar-items {
  display: flex;
  align-items: baseline;
  gap: 14px;
  min-width: 0;
  overflow: hidden;
}

.request-concurrency-bar-item {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  white-space: nowrap;
}

.request-concurrency-bar-provider {
  opacity: 0.7;
}

.request-concurrency-bar-slots,
.request-concurrency-bar-queue {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.request-concurrency-bar-queue {
  padding: 0 3px;
  border-radius: 3px;
  background: rgba(127, 127, 127, 0.14);
  font-size: 10px;
}

.request-concurrency-bar-muted {
  font-style: italic;
  opacity: 0.6;
}

.request-concurrency-dialog .request-concurrency-status {
  padding: 0;
}
`,xe=`
.request-concurrency-config {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 62vh;
  overflow-y: auto;
  padding-right: 4px;
}

.request-concurrency-config-title {
  margin-top: 6px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.55;
}

.request-concurrency-config-subtitle {
  font-size: 11px;
  font-weight: 600;
  opacity: 0.8;
}

.request-concurrency-config-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.06);
}

.request-concurrency-provider-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 6px;
}

.request-concurrency-provider-remove,
.request-concurrency-provider-add-button {
  padding: 4px 10px;
  border: 1px solid rgba(127, 127, 127, 0.4);
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.08);
  color: inherit;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.request-concurrency-provider-remove:hover,
.request-concurrency-provider-add-button:hover {
  background: rgba(127, 127, 127, 0.16);
}

.request-concurrency-provider-add {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6em auto;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.04);
}

/* The compound selector outranks the later .request-concurrency-input rule,
   whose right alignment would otherwise win and push the ID to the right. */
.request-concurrency-input.request-concurrency-provider-add-id {
  text-align: left;
}

.request-concurrency-retry {
  margin-left: 8px;
  padding: 3px 10px;
  border: 1px solid rgba(127, 127, 127, 0.4);
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.08);
  color: inherit;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.request-concurrency-retry:hover {
  background: rgba(127, 127, 127, 0.16);
}

.request-concurrency-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 8em;
  align-items: start;
  gap: 10px;
  padding: 3px 0;
}

.request-concurrency-field-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.request-concurrency-field-help {
  font-size: 11px;
  line-height: 1.35;
  opacity: 0.55;
}

.request-concurrency-config-intro,
.request-concurrency-config-help {
  margin: 0 0 4px;
  font-size: 11px;
  line-height: 1.45;
  opacity: 0.6;
}

.request-concurrency-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 10px;
  border-bottom: 1px solid rgba(127, 127, 127, 0.25);
}

.request-concurrency-tab {
  padding: 6px 12px;
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  opacity: 0.55;
  cursor: pointer;
}

.request-concurrency-tab.is-active {
  opacity: 1;
  border-bottom-color: currentColor;
}

.request-concurrency-field-inline {
  grid-template-columns: minmax(0, 1fr) auto;
}

.request-concurrency-field-label {
  font-size: 12px;
  opacity: 0.85;
}

.request-concurrency-input {
  width: 100%;
  padding: 3px 6px;
  border: 1px solid rgba(127, 127, 127, 0.35);
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.08);
  color: inherit;
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.request-concurrency-config-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}

.request-concurrency-save {
  padding: 5px 14px;
  border: 1px solid rgba(127, 127, 127, 0.4);
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.12);
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.request-concurrency-save:disabled {
  opacity: 0.5;
  cursor: default;
}

.request-concurrency-config-notice {
  font-size: 12px;
  opacity: 0.8;
}

.request-concurrency-config-error {
  font-size: 12px;
  color: hsl(0 70% 60%);
}
`,qe={type:"object",properties:{slots:{type:"integer",minimum:0},context:{type:"integer",minimum:0},budget:{type:"integer",minimum:0},breaker:{type:"integer",minimum:0},draining:{type:"integer",minimum:0}},required:["slots","context","budget","breaker","draining"],additionalProperties:!1},V={type:"object",properties:{providerID:{type:"string"},active:{type:"integer",minimum:0},queued:{type:"integer",minimum:0},max:{type:"integer",minimum:0},ceiling:{type:"integer",minimum:0},sessions:{type:"integer",minimum:0},activeSessionIDs:{type:"array",items:{type:"string"}},utilization:{type:"number",minimum:0,maximum:1},demand:{type:"number",minimum:0},tokensAvailable:{type:"integer",minimum:0},tokensCapacity:{type:"integer",minimum:0},tokensPausedUntil:{type:"integer",minimum:0},blocked:qe,contextInFlight:{type:"integer",minimum:0},contextCapacity:{type:"integer",minimum:0},breaker:{type:"string",enum:["closed","open","half-open"]},breakerRetryAfterMs:{type:"integer",minimum:0},stalls:{type:"integer",minimum:0}},required:["providerID","active","queued","max","ceiling","utilization","demand","tokensAvailable","tokensCapacity","tokensPausedUntil","blocked","breaker","breakerRetryAfterMs","stalls"],additionalProperties:!1},we={type:"object",properties:{timestamp:{type:"integer",minimum:0},providerID:{type:"string"},kind:{type:"string",enum:["acquired","queued","released","dequeued"]},sessionID:{type:"string"},active:{type:"integer",minimum:0},queued:{type:"integer",minimum:0},reason:{type:"string",enum:["slots","context","budget","breaker","draining"]}},required:["timestamp","providerID","kind","sessionID","active","queued"],additionalProperties:!1},Se={type:"object",properties:{sessionID:{type:"string"},title:{type:"string"},agent:{type:"string"},directory:{type:"string"},parentID:{type:"string"}},required:["sessionID"],additionalProperties:!1},G={type:"object",properties:{live:{type:"integer",minimum:0},active:{type:"integer",minimum:0},permits:{type:"integer",minimum:0},liveSessionIDs:{type:"array",items:{type:"string"}},queued:{type:"integer",minimum:0},max:{type:"integer",minimum:0},capacity:{type:"integer",minimum:0}},required:["live","active","permits","queued","max","capacity"],additionalProperties:!1},$e={type:"object",properties:{capacity:{type:"number",exclusiveMinimum:0},refillPerMinute:{type:"number",exclusiveMinimum:0},safetyFactor:{type:"number",exclusiveMinimum:0}},required:["capacity","refillPerMinute","safetyFactor"],additionalProperties:!1},Ce={type:"object",properties:{contextCapacity:{type:"integer",minimum:0},contextCeiling:{type:"integer",minimum:0},reserveShare:{type:"number",minimum:0,maximum:1},smallShare:{type:"number",minimum:0,maximum:1},agingMs:{type:"integer",minimum:0},queueDeadlineMs:{type:"integer",minimum:0},auxiliaryLeaseMs:{type:"integer",minimum:3e5},breaker:{type:"object",properties:{threshold:{type:"integer",minimum:1},cooldownMs:{type:"integer",minimum:0},mode:{type:"string",enum:["fail","wait"]}},required:["threshold","cooldownMs","mode"],additionalProperties:!1}},required:["contextCapacity","contextCeiling","reserveShare","smallShare","agingMs","queueDeadlineMs","auxiliaryLeaseMs","breaker"],additionalProperties:!1},J={type:"object",properties:{providers:{type:"object",additionalProperties:{type:"integer",minimum:1}},providerSetEditable:{type:"boolean"},tokens:{type:"object",additionalProperties:$e},scheduler:Ce,subagents:{type:"object",properties:{max:{type:"integer",minimum:0},hostAware:{type:"boolean"}},required:["max","hostAware"],additionalProperties:!1},adaptive:{type:"boolean"}},required:["providers","providerSetEditable","tokens","scheduler","subagents","adaptive"],additionalProperties:!1},ke={type:"object",properties:{ok:{type:"boolean"},errors:{type:"array",items:{type:"string"}},restartRequired:{type:"boolean"}},required:["ok","errors","restartRequired"],additionalProperties:!1},T={type:"object",properties:{},additionalProperties:!1},K={id:"request-concurrency-queue",methods:{status:{input:T,output:{type:"object",properties:{providers:{type:"array",items:V},transitions:{type:"array",items:we},sessionDetails:{type:"array",items:Se},subagents:G},required:["providers","transitions"],additionalProperties:!1}},summary:{input:T,output:{type:"object",properties:{providers:{type:"array",items:V},subagents:G},required:["providers"],additionalProperties:!1}},config:{input:T,output:J},save:{input:J,output:ke}},events:{changed:{schema:T}}},L=[{percent:0,hue:145,saturation:60,lightness:28},{percent:100,hue:120,saturation:60,lightness:60},{percent:150,hue:60,saturation:85,lightness:70},{percent:200,hue:32,saturation:95,lightness:55},{percent:250,hue:12,saturation:90,lightness:68},{percent:300,hue:0,saturation:70,lightness:35},{percent:350,hue:-24,saturation:75,lightness:42},{percent:400,hue:-40,saturation:70,lightness:30}];function R(t){const n=Number.isFinite(t)?Math.max(0,t):0,a=L[L.length-1];if(n>=a.percent)return X(a);for(let r=1;r<L.length;r+=1){const i=L[r-1],s=L[r];if(n>s.percent)continue;const c=(n-i.percent)/(s.percent-i.percent);return`hsl(${Math.round(N(i.hue,s.hue,c))} ${Math.round(N(i.saturation,s.saturation,c))}% ${Math.round(N(i.lightness,s.lightness,c))}%)`}return X(a)}function X(t){return`hsl(${t.hue} ${t.saturation}% ${t.lightness}%)`}function N(t,n,a){return t+(n-t)*a}const _e=5e3,Ae=500;function U(t){const n=t.tokensCapacity,a=Z(t.blocked),r=t.sessions??0;return{providerID:t.providerID,active:t.active,queued:t.queued,max:t.max,ceiling:t.ceiling,sessions:r,total:t.active+t.queued,slotLabel:`${t.active}/${t.max}`,queueLabel:t.queued>0?`+${t.queued}`:"",title:Ee(t,r,a),utilization:ee(t.utilization),demand:ee(t.demand),utilizationColor:R(t.active/t.max*100),demandColor:R(t.demand*100),tokensAvailable:t.tokensAvailable,tokensCapacity:t.tokensCapacity,tokensPausedUntil:t.tokensPausedUntil,blocked:t.blocked,blockedLabel:Z(t.blocked),tokensLabel:n===0?"":`${F(t.tokensAvailable)} / ${F(n)}`,tokensColor:n===0?"":R((1-t.tokensAvailable/n)*300)}}function Pe(t){if(!t)return"";const n=t.split(/[\\/]/).filter(Boolean);return n[n.length-1]??""}function Me(t){return t.replace(/^ses_/,"").slice(0,8)}function Ee(t,n,a){const r=n===1?"1 session":`${n} sessions`,i=t.queued>0?` · ${t.queued} waiting${a===""?"":` on ${a}`}`:"",s=t.tokensCapacity>0?` · ${F(t.tokensAvailable)} new-context tokens`:"";return`${t.active} of ${t.max} slots in use by ${r}${i}${s}`}function Z(t){const n=[];return t.slots>0&&n.push(`slots ${t.slots}`),t.context>0&&n.push(`context ${t.context}`),t.budget>0&&n.push(`budget ${t.budget}`),t.breaker>0&&n.push(`breaker ${t.breaker}`),t.draining>0&&n.push(`draining ${t.draining}`),n.join(" · ")}function H(t){if(!t)return;const n=t.capacity<t.max?`${t.capacity} of ${t.max}`:String(t.max),a=t.active??0;return{live:t.live,active:a,permits:t.permits,queued:t.queued,max:t.max,capacity:t.capacity,label:`${t.live} live · ${a} active · ${t.permits} permits · ${n} permit ceiling${t.queued>0?` · ${t.queued} waiting`:""}`}}function F(t){const n=Number.isFinite(t)?Math.max(0,t):0;return n>=1e6?`${(n/1e6).toFixed(1).replace(/\.0$/,"")}m`:n>=999500?"1m":n>=1e3?`${Math.round(n/1e3)}k`:String(Math.round(n))}function Le(t){return t.providers.map(n=>U(n))}const De=60,Ie={slots:"slots full",context:"context cap",budget:"token budget",breaker:"breaker open",draining:"draining"};function Te(t,n=De){if(n<=0)return[];const a=new Map((t.sessionDetails??[]).map(r=>[r.sessionID,r]));return t.transitions.slice(-n).reverse().map(r=>ze(r,a.get(r.sessionID)))}function ze(t,n){const a=t.kind==="queued"&&t.reason?Ie[t.reason]:"";return{time:Fe(t.timestamp),providerID:t.providerID,kind:t.kind,sessionID:t.sessionID,sessionLabel:n?.title?.trim()||Me(t.sessionID),agent:n?.agent??"",project:Pe(n?.directory),reason:a,active:t.active,queued:t.queued}}function je(t,n,a={}){const r=t(),i=a.method??"status",s=a.refetchIntervalMs??_e,c=a.coalesceWindowMs??Ae,g=i==="summary";let l=!1,m=0,b=null,y;const v=async()=>{const h=Ne(a.directory);return i==="summary"?await r.summary({},h):await r.status({},h)},f=h=>{if(h===null){b=null,n(null);return}if(g){const S=Re(h);if(S===b)return;b=S}n(h)},x=async()=>{const h=++m;let S;try{S=await v()}catch{!l&&h===m&&f(null);return}!l&&h===m&&f(S)};x();const $=r.events.on("changed",()=>{y||(y=setTimeout(()=>{y=void 0,x()},c))}),C=setInterval(()=>{x()},s);return()=>{l=!0,clearInterval(C),y&&(clearTimeout(y),y=void 0),$()}}function Re(t){const n=t;return JSON.stringify({providers:n.providers.map(U),subagents:H(n.subagents)??null})}function Ne(t){return t===void 0?void 0:{location:{directory:t}}}function ee(t){return`${Math.round(t*100)}%`}function Fe(t){const n=new Date(t),a=r=>String(r).padStart(2,"0");return`${a(n.getHours())}:${a(n.getMinutes())}:${a(n.getSeconds())}`}var Oe=e.template("<div class=request-concurrency-status-header aria-hidden=true><span>Provider</span><span>Active</span><span>Queued</span><span>Tokens</span><span>Util</span><span>Demand"),Be=e.template("<div class=request-concurrency-feed><div class=request-concurrency-feed-title>Recent activity"),Ue=e.template("<div class=request-concurrency-status>"),He=e.template("<div class=request-concurrency-status-unavailable>Status unavailable"),We=e.template('<div class=request-concurrency-status-row><span class=request-concurrency-status-provider></span><span class=request-concurrency-status-active><span></span><span class=request-concurrency-status-max></span></span><span class=request-concurrency-status-queued></span><span class=request-concurrency-status-tokens></span><span class=request-concurrency-status-utilization title="Utilization: active / max, capped at 100%"></span><span class=request-concurrency-status-demand title="Demand: (active + queued) / max">'),Qe=e.template("<div class=request-concurrency-subagents><span class=request-concurrency-subagents-label>Subagents</span><span class=request-concurrency-subagents-count>"),Ye=e.template("<span class=request-concurrency-feed-session-meta>"),Ve=e.template("<div class=request-concurrency-feed-row><span class=request-concurrency-feed-time></span><span></span><span class=request-concurrency-feed-provider></span><span class=request-concurrency-feed-agent></span><span class=request-concurrency-feed-reason></span><span class=request-concurrency-feed-session><span class=request-concurrency-feed-session-name></span></span><span class=request-concurrency-feed-counts>"),W=e.template("<span class=request-concurrency-field-help>"),Ge=e.template("<label class=request-concurrency-field><span class=request-concurrency-field-text><span class=request-concurrency-field-label></span></span><input class=request-concurrency-input type=number>"),Je=e.template('<label class="request-concurrency-field request-concurrency-field-inline"><span class=request-concurrency-field-text><span class=request-concurrency-field-label></span></span><input type=checkbox>'),Ke=e.template("<label class=request-concurrency-field><span class=request-concurrency-field-text><span class=request-concurrency-field-label></span></span><select class=request-concurrency-input>"),Xe=e.template("<option>"),Ze=e.template("<div class=request-concurrency-config-title>Subagents"),et=e.template("<p class=request-concurrency-config-help>A guard on how many live child-session permits exist at once, for host load and cost — not a model-request limit. A child waiting for a tool holds a permit but no provider slot, so a ceiling near the provider's concurrency throttles the fan-out below what the provider allows and adds a second queue. Set it well above the provider maximum, or leave it at 0 to turn the guard off. The live, active, and permit counts are reported either way when the guard is on."),tt=e.template("<div class=request-concurrency-config-title>Providers"),nt=e.template("<p class=request-concurrency-config-help>How many requests may be sent to each provider at the same time. Anything beyond that waits in a queue rather than failing. Set this to the number of parallel requests your plan allows; a higher number is not served by the provider."),rt=e.template("<p class=request-concurrency-config-help>The provider set comes from the plugin's options, so this dialog edits each maximum only. A maximum edited here applies to the running server and is discarded at the next start, so set a lasting maximum, and any add or remove, in the plugin options."),it=e.template('<div class=request-concurrency-provider-add><input class="request-concurrency-input request-concurrency-provider-add-id"type=text placeholder="provider ID"aria-label="New provider ID"><input class=request-concurrency-input type=number min=1 step=1 aria-label="New provider maximum"><button type=button class=request-concurrency-provider-add-button>Add provider'),te=e.template("<div class=request-concurrency-config-error>"),at=e.template("<button type=button class=request-concurrency-provider-remove>Remove"),st=e.template("<div class=request-concurrency-provider-row>"),ot=e.template("<button type=button class=request-concurrency-retry>Retry"),ct=e.template("<div class=request-concurrency-status-unavailable>"),lt=e.template("<span class=request-concurrency-config-notice>"),ut=e.template("<div class=request-concurrency-config><p class=request-concurrency-config-intro>These settings decide how many requests may run at once and what happens when a provider is slow or stops answering. Save applies the change to the running server immediately. Only adding or removing a provider needs a restart.</p><div class=request-concurrency-config-title>Token budget</div><p class=request-concurrency-config-help>Some providers cap how much brand-new text you may send in a short burst — text they have not already cached from earlier turns. This allowance refills over time. When it is used up, new requests wait for it to refill instead of being rejected.</p><div class=request-concurrency-config-title>Admission</div><p class=request-concurrency-config-help>These decide how many requests run at once and in what order waiting ones are served. The context cap matters most for big fan-outs: it counts the full prompt of every running request, not just the new text, so many long conversations at once can overload a provider even when the request count is within its limit.</p><div class=request-concurrency-config-title>Circuit breaker</div><p class=request-concurrency-config-help>If a provider accepts a request but never answers, every request would sit until it times out and the queue would keep growing. The breaker notices repeated silent failures and stops sending new requests for a while, so the queue stays small and you see the problem quickly.</p><div class=request-concurrency-config-title>Behaviour</div><div class=request-concurrency-config-actions><button type=button class=request-concurrency-save>"),dt=e.template("<div class=request-concurrency-config-group><div class=request-concurrency-config-subtitle>"),pt=e.template("<span class=request-concurrency-bar-items>"),mt=e.template('<button type=button class=request-concurrency-bar title="Open concurrency details"aria-label="Open concurrency details"><span class=request-concurrency-bar-label>Concurrency'),gt=e.template("<span class=request-concurrency-bar-muted>Status unavailable"),ht=e.template("<span class=request-concurrency-bar-queue>"),ft=e.template("<span class=request-concurrency-bar-item><span class=request-concurrency-bar-provider></span><span class=request-concurrency-bar-slots>"),yt=e.template("<span class=request-concurrency-bar-item><span class=request-concurrency-bar-provider>subagents</span><span>"),bt=e.template("<div class=request-concurrency-dialog><div class=request-concurrency-tabs role=tablist><button type=button role=tab>Queue</button><button type=button role=tab>Config</button></div><div></div><div>"),vt=e.template("<div class=request-concurrency-status-unavailable>Settings unavailable");const xt="Status unavailable",qt={providers:[]};function ne(t){if(t===null)return{unavailable:!0,rows:[],transitions:[]};const n=H(t.subagents);return{unavailable:!1,rows:Le(t),transitions:Te(t),...n?{subagents:n}:{}}}function re(t){if(t===null)return{unavailable:!0,rows:[]};const n=H(t.subagents);return{unavailable:!1,rows:t.providers.map(U),...n?{subagents:n}:{}}}function ie(t){return t===null?null:{providers:t.providers,transitions:[],...t.subagents?{subagents:t.subagents}:{}}}function Q(t,n,a,r){return t==="dialog"&&!n?null:je(()=>a,r,t==="bar"?{method:"summary"}:{method:"status"})}function ae(t){const n=()=>ne(t.snapshot);return(()=>{var a=Ue();return e.insert(a,e.createComponent(o.Show,{get when(){return!n().unavailable},get fallback(){return He()},get children(){return[e.createComponent(o.Show,{get when(){return n().rows.length>0},get children(){return Oe()}}),e.createComponent(o.For,{get each(){return n().rows},children:r=>(()=>{var i=We(),s=i.firstChild,c=s.nextSibling,g=c.firstChild,l=g.nextSibling,m=c.nextSibling,b=m.nextSibling,y=b.nextSibling,v=y.nextSibling;return e.insert(s,()=>r.providerID),e.insert(g,()=>r.active),e.insert(l,()=>` / ${r.max}`),e.insert(m,()=>r.queued),e.insert(b,(()=>{var f=e.memo(()=>r.tokensCapacity>0);return()=>f()?r.tokensLabel:"—"})()),e.insert(y,()=>r.utilization),e.insert(v,()=>r.demand),e.effect(f=>{var x=r.demandColor,$=r.providerID,C=`${r.active} of ${r.max} slots in use by ${r.sessions} ${r.sessions===1?"session":"sessions"}`,h=r.utilizationColor,S=r.demandColor,A=r.blockedLabel===""?`${r.queued} waiting`:`${r.queued} waiting (${r.blockedLabel})`,I=r.tokensColor,u=r.tokensCapacity>0?`${r.tokensAvailable} of ${r.tokensCapacity} new-context tokens available`:"No token budget configured",d=r.utilizationColor,q=r.demandColor;return x!==f.e&&e.setStyleProperty(i,"border-left-color",f.e=x),$!==f.t&&e.setAttribute(s,"title",f.t=$),C!==f.a&&e.setAttribute(c,"title",f.a=C),h!==f.o&&e.setStyleProperty(g,"color",f.o=h),S!==f.i&&e.setStyleProperty(m,"color",f.i=S),A!==f.n&&e.setAttribute(m,"title",f.n=A),I!==f.s&&e.setStyleProperty(b,"color",f.s=I),u!==f.h&&e.setAttribute(b,"title",f.h=u),d!==f.r&&e.setStyleProperty(y,"color",f.r=d),q!==f.d&&e.setStyleProperty(v,"color",f.d=q),f},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0,n:void 0,s:void 0,h:void 0,r:void 0,d:void 0}),i})()}),e.createComponent(o.Show,{get when(){return n().subagents},children:r=>(()=>{var i=Qe(),s=i.firstChild,c=s.nextSibling;return e.insert(c,()=>r().label),e.effect(()=>e.setAttribute(c,"title",`${r().live} live child sessions hold a permit (${r().active} are active on the model, the rest are running a tool); ${r().permits} permits are held; ${r().queued} launches wait for a permit, which is a separate limit from the model-request queue`)),i})()}),e.createComponent(o.Show,{get when(){return n().transitions.length>0},get children(){var r=Be();return r.firstChild,e.insert(r,e.createComponent(o.For,{get each(){return n().transitions},children:i=>(()=>{var s=Ve(),c=s.firstChild,g=c.nextSibling,l=g.nextSibling,m=l.nextSibling,b=m.nextSibling,y=b.nextSibling,v=y.firstChild,f=y.nextSibling;return e.insert(c,()=>i.time),e.insert(g,()=>i.kind),e.insert(l,()=>i.providerID),e.insert(m,()=>i.agent),e.insert(b,()=>i.reason),e.insert(v,()=>i.sessionLabel),e.insert(y,e.createComponent(o.Show,{get when(){return i.project!==""},get children(){var x=Ye();return e.insert(x,()=>` · ${i.project}`),x}}),null),e.insert(f,()=>`${i.active} active · ${i.queued} queued`),e.effect(x=>{var $=`request-concurrency-feed-kind is-${i.kind}`,C=i.providerID,h=i.project===""?i.sessionID:`${i.sessionID} · ${i.project}`;return $!==x.e&&e.className(g,x.e=$),C!==x.t&&e.setAttribute(l,"title",x.t=C),h!==x.a&&e.setAttribute(y,"title",x.a=h),x},{e:void 0,t:void 0,a:void 0}),s})()}),null),r}})]}})),a})()}function se(t,n,a){if(n.length===0)return a;const[r,...i]=n,s={...t},c=s[r];return s[r]=i.length===0?a:se(c,i,a),s}function w(t){return(()=>{var n=Ge(),a=n.firstChild,r=a.firstChild,i=a.nextSibling;return e.insert(r,()=>t.label),e.insert(a,e.createComponent(o.Show,{get when(){return t.help},get children(){var s=W();return e.insert(s,()=>t.help),s}}),null),e.addEventListener(i,"input",s=>{const c=Number(s.currentTarget.value);Number.isFinite(c)&&t.onChange(c)}),e.effect(()=>e.setAttribute(i,"step",t.step??1)),e.effect(()=>i.value=String(t.value)),n})()}function oe(t){return(()=>{var n=Je(),a=n.firstChild,r=a.firstChild,i=a.nextSibling;return e.insert(r,()=>t.label),e.insert(a,e.createComponent(o.Show,{get when(){return t.help},get children(){var s=W();return e.insert(s,()=>t.help),s}}),null),e.addEventListener(i,"change",s=>t.onChange(s.currentTarget.checked)),e.effect(()=>i.checked=t.value),n})()}function wt(t){return(()=>{var n=Ke(),a=n.firstChild,r=a.firstChild,i=a.nextSibling;return e.insert(r,()=>t.label),e.insert(a,e.createComponent(o.Show,{get when(){return t.help},get children(){var s=W();return e.insert(s,()=>t.help),s}}),null),e.addEventListener(i,"change",s=>t.onChange(s.currentTarget.value)),e.insert(i,e.createComponent(o.For,{get each(){return t.options},children:s=>(()=>{var c=Xe();return e.insert(c,()=>s.label),e.effect(()=>c.value=s.value),c})()})),e.effect(()=>i.value=t.value),n})()}function O(t,n){return{...t,...n}}function ce(t){return[Ze(),et(),e.createComponent(w,{label:"Live child permits",help:"A runaway guard, not a concurrency limit. A child running a tool holds a permit here but not against the provider. 0 turns the guard off.",get value(){return t.max},onChange:n=>t.onChange(O({max:t.max,hostAware:t.hostAware},{max:n}))}),e.createComponent(oe,{label:"Host-aware ceiling",help:"When on, the machine's one-minute load average lowers the permit ceiling above, so a busy machine admits fewer launches than the maximum permits. When off, the maximum always applies.",get value(){return t.hostAware},onChange:n=>t.onChange(O({max:t.max,hostAware:t.hostAware},{hostAware:n}))})]}function le(t,n){if(n.kind==="add"){const i=n.providerID.trim();if(i==="")throw new Error("A provider ID is required.");if(Object.hasOwn(t.providers,i))throw new Error(`Provider "${i}" is already configured.`);if(!Number.isInteger(n.max)||n.max<1)throw new Error("The maximum must be a positive integer.");return{providers:{...t.providers,[i]:n.max},tokens:{...t.tokens}}}const a={...t.providers},r={...t.tokens};return delete a[n.providerID],delete r[n.providerID],{providers:a,tokens:r}}function B(t){return{providerError:"",notice:""}}function ue(t){return t!==null&&t.ok&&t.restartRequired}function de(t){const[n,a]=o.createSignal(""),[r,i]=o.createSignal("1"),s=()=>t.setEditable??!0,c=()=>{t.onAdd(n(),Number(r()))&&(a(""),i("1"))};return[tt(),nt(),e.createComponent(o.Show,{get when(){return!s()},get children(){return rt()}}),e.createComponent(o.For,{get each(){return Object.keys(t.providers)},children:g=>(()=>{var l=st();return e.insert(l,e.createComponent(w,{label:`${g} · max concurrent`,get value(){return t.providers[g]},onChange:m=>t.onMaxChange(g,m)}),null),e.insert(l,e.createComponent(o.Show,{get when(){return s()},get children(){var m=at();return e.addEventListener(m,"click",()=>t.onRemove(g)),e.setAttribute(m,"aria-label",`Remove ${g}`),e.setAttribute(m,"title",`Remove ${g}`),m}}),null),l})()}),e.createComponent(o.Show,{get when(){return s()},get children(){var g=it(),l=g.firstChild,m=l.nextSibling,b=m.nextSibling;return e.addEventListener(l,"input",y=>a(y.currentTarget.value)),e.addEventListener(m,"input",y=>i(y.currentTarget.value)),e.addEventListener(b,"click",c),e.effect(()=>l.value=n()),e.effect(()=>m.value=r()),g}}),e.createComponent(o.Show,{get when(){return t.error},get children(){var g=te();return e.insert(g,()=>t.error),g}})]}function pe(t){const[n,a]=o.createSignal(null),[r,i]=o.createSignal([]),[s,c]=o.createSignal(""),[g,l]=o.createSignal(""),[m,b]=o.createSignal(!1),[y,v]=o.createSignal(!0),[f,x]=o.createSignal(null),[$,C]=o.createSignal(0);o.createEffect(()=>{$();let u=!1;Promise.resolve().then(()=>t.client.config({})).then(d=>{u||(a(d),v(!1))}).catch(d=>{u||(i([`Could not read the plugin settings: ${d instanceof Error?d.message:String(d)}`]),v(!1))}),o.onCleanup(()=>{u=!0})});const h=(u,d)=>{const q=n();if(!q)return;a(se(q,u,d));const P=B({providerError:g(),notice:s()});l(P.providerError),c(P.notice)},S=()=>{i([]),v(!0),C(u=>u+1)},A=u=>{const d=n();if(!d)return!1;try{const q=le({providers:d.providers,tokens:d.tokens},u);return a({...d,providers:q.providers,tokens:q.tokens}),l(""),c(""),!0}catch(q){return l(q instanceof Error?q.message:String(q)),!1}},I=async()=>{const u=n();if(!u)return;b(!0),i([]);const d=B({providerError:g(),notice:s()});l(d.providerError),c(d.notice);try{const q=await t.client.save(u);x(q),q.ok?c(q.restartRequired?"Saved. Changing the provider set needs a restart; reopen this dialog to edit the saved set.":"Saved and applied to the running server."):i(q.errors)}catch(q){x(null),i([`The save request failed: ${q instanceof Error?q.message:String(q)}`])}finally{b(!1)}};return[e.createComponent(o.Show,{get when(){return n()},get fallback(){return(()=>{var u=ct();return e.insert(u,()=>y()?"Loading settings…":"Settings unavailable",null),e.insert(u,e.createComponent(o.Show,{get when(){return!y()},get children(){var d=ot();return e.addEventListener(d,"click",S),d}}),null),u})()},children:u=>(()=>{var d=ut(),q=d.firstChild,P=q.nextSibling,he=P.nextSibling,Y=he.nextSibling,fe=Y.nextSibling,_=fe.nextSibling,ye=_.nextSibling,M=ye.nextSibling,z=M.nextSibling,j=z.firstChild;return e.insert(d,e.createComponent(de,{get providers(){return u().providers},onMaxChange:(p,k)=>h(["providers",p],k),onRemove:p=>A({kind:"remove",providerID:p}),onAdd:(p,k)=>A({kind:"add",providerID:p,max:k}),get error(){return g()},get setEditable(){return u().providerSetEditable}}),P),e.insert(d,e.createComponent(o.For,{get each(){return Object.keys(u().tokens)},children:p=>(()=>{var k=dt(),be=k.firstChild;return e.insert(be,p),e.insert(k,e.createComponent(w,{label:"Capacity",help:"Brand-new tokens that may be sent in one burst before requests have to wait. Use the provider's documented burst allowance, for example 500000.",get value(){return u().tokens[p].capacity},onChange:E=>h(["tokens",p,"capacity"],E)}),null),e.insert(k,e.createComponent(w,{label:"Refill per minute",help:"How many brand-new tokens become available again each minute. Use the provider's documented refill rate, for example 500000 per minute.",get value(){return u().tokens[p].refillPerMinute},onChange:E=>h(["tokens",p,"refillPerMinute"],E)}),null),e.insert(k,e.createComponent(w,{label:"Safety factor",step:.05,help:"How much to over-estimate a request before charging it. 1.1 adds a 10% margin, so the allowance is reached slightly early rather than exceeded.",get value(){return u().tokens[p].safetyFactor},onChange:E=>h(["tokens",p,"safetyFactor"],E)}),null),k})()}),Y),e.insert(d,e.createComponent(w,{label:"Context in flight (tokens)",help:"The sum of the full prompts of all running requests. A request waits if sending it would push that total over this number. 0 turns the cap off.",get value(){return u().scheduler.contextCapacity},onChange:p=>h(["scheduler","contextCapacity"],p)}),_),e.insert(d,e.createComponent(w,{label:"Context ceiling (tokens)",help:"The largest value the context cap above may grow back to after a stall. The cap shrinks only when the breaker opens, then grows back in quarters on clean completions. 0 keeps the cap fixed at the value above.",get value(){return u().scheduler.contextCeiling},onChange:p=>h(["scheduler","contextCeiling"],p)}),_),e.insert(d,e.createComponent(w,{label:"Reserve share",step:.05,help:"The part of the token budget that small requests may not use, so a large request is not blocked by a stream of small ones. 0.25 keeps 25% free.",get value(){return u().scheduler.reserveShare},onChange:p=>h(["scheduler","reserveShare"],p)}),_),e.insert(d,e.createComponent(w,{label:"Small-request share",step:.05,help:"A request whose cost is at most this fraction of the budget counts as small and must leave the reserve alone. Anything larger may use the reserve.",get value(){return u().scheduler.smallShare},onChange:p=>h(["scheduler","smallShare"],p)}),_),e.insert(d,e.createComponent(w,{label:"Queue aging (ms)",help:"After this many milliseconds a waiting request stops respecting the reserve and the context cap, so a large request cannot be blocked forever by smaller ones. 0 disables the window: a waiting request keeps respecting both.",get value(){return u().scheduler.agingMs},onChange:p=>h(["scheduler","agingMs"],p)}),_),e.insert(d,e.createComponent(w,{label:"Queue deadline (ms)",help:"How long a request may wait before the plugin gives up and reports a queue timeout. 0 waits as long as needed. Note that the client already abandons a request after 300000 ms, so a larger deadline never fires.",get value(){return u().scheduler.queueDeadlineMs},onChange:p=>h(["scheduler","queueDeadlineMs"],p)}),_),e.insert(d,e.createComponent(w,{label:"Auxiliary lease (ms)",help:"How long a title, compaction, or generate request may hold a slot with no response before the plugin frees it. The value must be at least 300000 ms, the client's header timeout, so a request the client still considers alive is never freed; a shorter value is rejected.",get value(){return u().scheduler.auxiliaryLeaseMs},onChange:p=>h(["scheduler","auxiliaryLeaseMs"],p)}),_),e.insert(d,e.createComponent(w,{label:"Stalls before opening",help:"How many failed attempts in a row, with no response at all, open the breaker. 3 gives the provider three chances.",get value(){return u().scheduler.breaker.threshold},onChange:p=>h(["scheduler","breaker","threshold"],p)}),M),e.insert(d,e.createComponent(w,{label:"Cooldown (ms)",help:"How long the breaker stays open. After this, one test request is allowed: if it succeeds the breaker closes, if it stalls the breaker reopens.",get value(){return u().scheduler.breaker.cooldownMs},onChange:p=>h(["scheduler","breaker","cooldownMs"],p)}),M),e.insert(d,e.createComponent(wt,{label:"When open",help:"fail fast: new requests are rejected immediately, so you notice the outage now. wait: they stay queued and resume when the cooldown ends.",get value(){return u().scheduler.breaker.mode},options:[{value:"fail",label:"fail fast"},{value:"wait",label:"wait for cooldown"}],onChange:p=>h(["scheduler","breaker","mode"],p)}),M),e.insert(d,e.createComponent(ce,{get max(){return u().subagents.max},get hostAware(){return u().subagents.hostAware},onChange:p=>{h(["subagents","hostAware"],p.hostAware),h(["subagents","max"],p.max)}}),M),e.insert(d,e.createComponent(oe,{label:"Adaptive request width",help:"When on, the number of concurrent requests is halved after a capacity failure (a concurrency 429, a transport failure, or a 5xx) and raised by one after four successful requests in a row. A burst-protection 429 pauses the token bucket instead. When off, the provider maximum above is always used.",get value(){return u().adaptive},onChange:p=>h(["adaptive"],p)}),z),e.addEventListener(j,"click",I),e.insert(j,()=>m()?"Saving…":"Save"),e.insert(z,e.createComponent(o.Show,{get when(){return s()},get children(){var p=lt();return e.insert(p,s),p}}),null),e.effect(()=>j.disabled=m()||ue(f())),d})()}),e.createComponent(o.For,{get each(){return r()},children:u=>(()=>{var d=te();return e.insert(d,u),d})()})]}function me(t){const n=()=>re(t.summary);return e.createComponent(o.Show,{get when(){return n().unavailable||n().rows.length>0},get children(){var a=mt();return a.firstChild,e.addEventListener(a,"click",()=>t.onOpen()),e.insert(a,e.createComponent(o.Show,{get when(){return!n().unavailable},get fallback(){return gt()},get children(){var r=pt();return e.insert(r,e.createComponent(o.For,{get each(){return n().rows},children:i=>(()=>{var s=ft(),c=s.firstChild,g=c.nextSibling;return e.insert(c,()=>i.providerID),e.insert(g,()=>i.slotLabel),e.insert(s,e.createComponent(o.Show,{get when(){return i.queued>0},get children(){var l=ht();return e.insert(l,()=>i.queueLabel),e.effect(m=>{var b=i.demandColor,y=i.title;return b!==m.e&&e.setStyleProperty(l,"color",m.e=b),y!==m.t&&e.setAttribute(l,"title",m.t=y),m},{e:void 0,t:void 0}),l}}),null),e.effect(l=>{var m=i.utilizationColor,b=i.title;return m!==l.e&&e.setStyleProperty(g,"color",l.e=m),b!==l.t&&e.setAttribute(g,"title",l.t=b),l},{e:void 0,t:void 0}),s})()}),null),e.insert(r,e.createComponent(o.Show,{get when(){return n().subagents},children:i=>(()=>{var s=yt(),c=s.firstChild,g=c.nextSibling;return e.insert(g,()=>i().label),e.effect(()=>e.setAttribute(s,"title",`${i().live} live child sessions hold a permit (${i().active} active on the model); ${i().permits} permits are held; ${i().queued} launches wait for a permit`)),s})()}),null),r}}),null),a}})}function St(t){const n=D.usePlugin(),[a,r]=o.createSignal("queue"),[i,s]=o.createSignal(ie(t.summary()));return o.createEffect(()=>{const c=t.statusClient;if(!c)return;const g=Q("dialog",!0,c,l=>s(l));o.onCleanup(()=>g?.())}),e.createComponent(n.ui.Dialog,{title:"Concurrency",size:"x-large",get children(){var c=bt(),g=c.firstChild,l=g.firstChild,m=l.nextSibling,b=g.nextSibling,y=b.nextSibling;return e.addEventListener(l,"click",()=>r("queue")),e.addEventListener(m,"click",()=>r("config")),e.insert(b,e.createComponent(ae,{get snapshot(){return i()}})),e.insert(y,e.createComponent(o.Show,{get when(){return t.client},get fallback(){return vt()},children:v=>e.createComponent(pe,{get client(){return v()}})})),e.effect(v=>{var f=a()==="queue",x=`request-concurrency-tab${a()==="queue"?" is-active":""}`,$=a()==="config",C=`request-concurrency-tab${a()==="config"?" is-active":""}`,h=a()==="queue"?"block":"none",S=a()==="config"?"block":"none";return f!==v.e&&e.setAttribute(l,"aria-selected",v.e=f),x!==v.t&&e.className(l,v.t=x),$!==v.a&&e.setAttribute(m,"aria-selected",v.a=$),C!==v.o&&e.className(m,v.o=C),h!==v.i&&e.setStyleProperty(b,"display",v.i=h),S!==v.n&&e.setStyleProperty(y,"display",v.n=S),v},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0,n:void 0}),c}})}function ge(){const t=D.usePlugin(),[n,a]=o.createSignal(qt),[r,i]=o.createSignal(!1),[s,c]=o.createSignal(null),[g,l]=o.createSignal(null);o.createEffect(()=>{const b=t.servers.list().map(x=>t.servers.get(x)),y=b.find(x=>x?.builtin)??b.find(Boolean);if(!y)return;c(y.client.rpc(K));const v=y.client.rpc(K);l(v);const f=Q("bar",!0,v,x=>{a(x),i(!0)});o.onCleanup(()=>f?.())});const m=()=>{t.dialogs.open(()=>e.createComponent(St,{summary:n,get client(){return s()},get statusClient(){return g()}}))};return e.createComponent(o.Show,{get when(){return r()},get children(){return e.createComponent(me,{get summary(){return n()},onOpen:m})}})}const $t=D.Plugin.define({setup(t){t.add(D.Slot,{at:"window.bottom",render:()=>e.createComponent(ge,{})}),t.add(D.Style,ve+xe)}});exports.ConfigForm=pe;exports.ProvidersSection=de;exports.STATUS_UNAVAILABLE=xt;exports.StatusBar=ge;exports.StatusBarBody=me;exports.StatusBody=ae;exports.SubagentsSection=ce;exports.barStateFrom=re;exports.clearedMessages=B;exports.default=$t;exports.editedProviders=le;exports.editedSubagents=O;exports.saveDisabled=ue;exports.seedSnapshot=ie;exports.startSubscription=Q;exports.statusBodyState=ne;
