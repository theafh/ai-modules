"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const e=require("solid-js/web"),o=require("solid-js"),E=require("@opencode/plugin/gui"),he=`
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
`,fe=`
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

.request-concurrency-provider-add-id {
  text-align: left;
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
`,ye={type:"object",properties:{slots:{type:"integer",minimum:0},context:{type:"integer",minimum:0},budget:{type:"integer",minimum:0},breaker:{type:"integer",minimum:0},draining:{type:"integer",minimum:0}},required:["slots","context","budget","breaker","draining"],additionalProperties:!1},W={type:"object",properties:{providerID:{type:"string"},active:{type:"integer",minimum:0},queued:{type:"integer",minimum:0},max:{type:"integer",minimum:0},ceiling:{type:"integer",minimum:0},sessions:{type:"integer",minimum:0},activeSessionIDs:{type:"array",items:{type:"string"}},utilization:{type:"number",minimum:0,maximum:1},demand:{type:"number",minimum:0},tokensAvailable:{type:"integer",minimum:0},tokensCapacity:{type:"integer",minimum:0},tokensPausedUntil:{type:"integer",minimum:0},blocked:ye,contextInFlight:{type:"integer",minimum:0},contextCapacity:{type:"integer",minimum:0},breaker:{type:"string",enum:["closed","open","half-open"]},breakerRetryAfterMs:{type:"integer",minimum:0},stalls:{type:"integer",minimum:0}},required:["providerID","active","queued","max","ceiling","utilization","demand","tokensAvailable","tokensCapacity","tokensPausedUntil","blocked","breaker","breakerRetryAfterMs","stalls"],additionalProperties:!1},be={type:"object",properties:{timestamp:{type:"integer",minimum:0},providerID:{type:"string"},kind:{type:"string",enum:["acquired","queued","released","dequeued"]},sessionID:{type:"string"},active:{type:"integer",minimum:0},queued:{type:"integer",minimum:0},reason:{type:"string",enum:["slots","context","budget","breaker","draining"]}},required:["timestamp","providerID","kind","sessionID","active","queued"],additionalProperties:!1},ve={type:"object",properties:{sessionID:{type:"string"},title:{type:"string"},agent:{type:"string"},directory:{type:"string"},parentID:{type:"string"}},required:["sessionID"],additionalProperties:!1},Q={type:"object",properties:{live:{type:"integer",minimum:0},calling:{type:"integer",minimum:0},queued:{type:"integer",minimum:0},max:{type:"integer",minimum:0},capacity:{type:"integer",minimum:0}},required:["live","calling","queued","max","capacity"],additionalProperties:!1},xe={type:"object",properties:{capacity:{type:"integer",minimum:1},refillPerMinute:{type:"integer",minimum:1},safetyFactor:{type:"number",minimum:.1,maximum:10}},required:["capacity","refillPerMinute","safetyFactor"],additionalProperties:!1},qe={type:"object",properties:{contextCapacity:{type:"integer",minimum:0},contextCeiling:{type:"integer",minimum:0},reserveShare:{type:"number",minimum:0,maximum:1},smallShare:{type:"number",minimum:0,maximum:1},agingMs:{type:"integer",minimum:0},queueDeadlineMs:{type:"integer",minimum:0},auxiliaryLeaseMs:{type:"integer",minimum:0},breaker:{type:"object",properties:{threshold:{type:"integer",minimum:1},cooldownMs:{type:"integer",minimum:0},mode:{type:"string",enum:["fail","wait"]}},required:["threshold","cooldownMs","mode"],additionalProperties:!1}},required:["contextCapacity","contextCeiling","reserveShare","smallShare","agingMs","queueDeadlineMs","auxiliaryLeaseMs","breaker"],additionalProperties:!1},Y={type:"object",properties:{providers:{type:"object",additionalProperties:{type:"integer",minimum:1}},providerSetEditable:{type:"boolean"},tokens:{type:"object",additionalProperties:xe},scheduler:qe,subagents:{type:"object",properties:{max:{type:"integer",minimum:0},hostAware:{type:"boolean"}},required:["max","hostAware"],additionalProperties:!1},adaptive:{type:"boolean"}},required:["providers","providerSetEditable","tokens","scheduler","subagents","adaptive"],additionalProperties:!1},we={type:"object",properties:{ok:{type:"boolean"},errors:{type:"array",items:{type:"string"}},restartRequired:{type:"boolean"}},required:["ok","errors","restartRequired"],additionalProperties:!1},I={type:"object",properties:{},additionalProperties:!1},V={id:"request-concurrency-queue",methods:{status:{input:I,output:{type:"object",properties:{providers:{type:"array",items:W},transitions:{type:"array",items:be},sessionDetails:{type:"array",items:ve},subagents:Q},required:["providers","transitions"],additionalProperties:!1}},summary:{input:I,output:{type:"object",properties:{providers:{type:"array",items:W},subagents:Q},required:["providers"],additionalProperties:!1}},config:{input:I,output:Y},save:{input:Y,output:we}},events:{changed:{schema:I}}},M=[{percent:0,hue:145,saturation:60,lightness:28},{percent:100,hue:120,saturation:60,lightness:60},{percent:150,hue:60,saturation:85,lightness:70},{percent:200,hue:32,saturation:95,lightness:55},{percent:250,hue:12,saturation:90,lightness:68},{percent:300,hue:0,saturation:70,lightness:35},{percent:350,hue:-24,saturation:75,lightness:42},{percent:400,hue:-40,saturation:70,lightness:30}];function j(t){const n=Number.isFinite(t)?Math.max(0,t):0,s=M[M.length-1];if(n>=s.percent)return G(s);for(let r=1;r<M.length;r+=1){const a=M[r-1],i=M[r];if(n>i.percent)continue;const c=(n-a.percent)/(i.percent-a.percent);return`hsl(${Math.round(N(a.hue,i.hue,c))} ${Math.round(N(a.saturation,i.saturation,c))}% ${Math.round(N(a.lightness,i.lightness,c))}%)`}return G(s)}function G(t){return`hsl(${t.hue} ${t.saturation}% ${t.lightness}%)`}function N(t,n,s){return t+(n-t)*s}const Se=5e3,Ce=500;function O(t){const n=t.tokensCapacity,s=J(t.blocked),r=t.sessions??0;return{providerID:t.providerID,active:t.active,queued:t.queued,max:t.max,ceiling:t.ceiling,sessions:r,total:t.active+t.queued,slotLabel:`${t.active}/${t.max}`,queueLabel:t.queued>0?`+${t.queued}`:"",title:_e(t,r,s),utilization:K(t.utilization),demand:K(t.demand),utilizationColor:j(t.active/t.max*100),demandColor:j(t.demand*100),tokensAvailable:t.tokensAvailable,tokensCapacity:t.tokensCapacity,tokensPausedUntil:t.tokensPausedUntil,blocked:t.blocked,blockedLabel:J(t.blocked),tokensLabel:n===0?"":`${R(t.tokensAvailable)} / ${R(n)}`,tokensColor:n===0?"":j((1-t.tokensAvailable/n)*300)}}function $e(t){if(!t)return"";const n=t.split(/[\\/]/).filter(Boolean);return n[n.length-1]??""}function ke(t){return t.replace(/^ses_/,"").slice(0,8)}function _e(t,n,s){const r=n===1?"1 session":`${n} sessions`,a=t.queued>0?` · ${t.queued} waiting${s===""?"":` on ${s}`}`:"",i=t.tokensCapacity>0?` · ${R(t.tokensAvailable)} new-context tokens`:"";return`${t.active} of ${t.max} slots in use by ${r}${a}${i}`}function J(t){const n=[];return t.slots>0&&n.push(`slots ${t.slots}`),t.context>0&&n.push(`context ${t.context}`),t.budget>0&&n.push(`budget ${t.budget}`),t.breaker>0&&n.push(`breaker ${t.breaker}`),t.draining>0&&n.push(`draining ${t.draining}`),n.join(" · ")}function B(t){if(!t)return;const n=t.capacity<t.max?`${t.capacity} of ${t.max}`:String(t.max),s=t.calling??0;return{live:t.live,calling:s,queued:t.queued,max:t.max,capacity:t.capacity,label:`${t.live}/${n} live · ${s} calling${t.queued>0?` · ${t.queued} waiting`:""}`}}function R(t){const n=Number.isFinite(t)?Math.max(0,t):0;return n>=1e6?`${(n/1e6).toFixed(1).replace(/\.0$/,"")}m`:n>=1e3?`${Math.round(n/1e3)}k`:String(Math.round(n))}function Ae(t){return t.providers.map(n=>O(n))}const Pe=60,Le={slots:"slots full",context:"context cap",budget:"token budget",breaker:"breaker open",draining:"draining"};function Me(t,n=Pe){const s=new Map((t.sessionDetails??[]).map(r=>[r.sessionID,r]));return t.transitions.slice(-n).reverse().map(r=>Ee(r,s.get(r.sessionID)))}function Ee(t,n){const s=t.kind==="queued"&&t.reason?Le[t.reason]:"";return{time:ze(t.timestamp),providerID:t.providerID,kind:t.kind,sessionID:t.sessionID,sessionLabel:n?.title?.trim()||ke(t.sessionID),agent:n?.agent??"",project:$e(n?.directory),reason:s,active:t.active,queued:t.queued}}function De(t,n,s={}){const r=t(),a=s.method??"status",i=s.refetchIntervalMs??Se,c=s.coalesceWindowMs??Ce,h=a==="summary";let p=!1,m=0,g=null,y;const q=async()=>{const x=Te(s.directory);return a==="summary"?await r.summary({},x):await r.status({},x)},f=x=>{if(x===null){g=null,n(null);return}if(h){const l=Ie(x);if(l===g)return;g=l}n(x)},b=async()=>{const x=++m;let l;try{l=await q()}catch{!p&&x===m&&f(null);return}!p&&x===m&&f(l)};b();const v=r.events.on("changed",()=>{y||(y=setTimeout(()=>{y=void 0,b()},c))}),C=setInterval(()=>{b()},i);return()=>{p=!0,clearInterval(C),y&&(clearTimeout(y),y=void 0),v()}}function Ie(t){const n=t;return JSON.stringify({providers:n.providers.map(O),subagents:B(n.subagents)??null})}function Te(t){return t===void 0?void 0:{location:{directory:t}}}function K(t){return`${Math.round(t*100)}%`}function ze(t){const n=new Date(t),s=r=>String(r).padStart(2,"0");return`${s(n.getHours())}:${s(n.getMinutes())}:${s(n.getSeconds())}`}var je=e.template("<div class=request-concurrency-status-header aria-hidden=true><span>Provider</span><span>Active</span><span>Queued</span><span>Tokens</span><span>Util</span><span>Demand"),Ne=e.template("<div class=request-concurrency-feed><div class=request-concurrency-feed-title>Recent activity"),Re=e.template("<div class=request-concurrency-status>"),Fe=e.template("<div class=request-concurrency-status-unavailable>Status unavailable"),Oe=e.template('<div class=request-concurrency-status-row><span class=request-concurrency-status-provider></span><span class=request-concurrency-status-active><span></span><span class=request-concurrency-status-max></span></span><span class=request-concurrency-status-queued></span><span class=request-concurrency-status-tokens></span><span class=request-concurrency-status-utilization title="Utilization: active / max, capped at 100%"></span><span class=request-concurrency-status-demand title="Demand: (active + queued) / max">'),Be=e.template("<div class=request-concurrency-subagents><span class=request-concurrency-subagents-label>Subagents</span><span class=request-concurrency-subagents-count>"),Ue=e.template("<span class=request-concurrency-feed-session-meta>"),He=e.template("<div class=request-concurrency-feed-row><span class=request-concurrency-feed-time></span><span></span><span class=request-concurrency-feed-provider></span><span class=request-concurrency-feed-agent></span><span class=request-concurrency-feed-reason></span><span class=request-concurrency-feed-session><span class=request-concurrency-feed-session-name></span></span><span class=request-concurrency-feed-counts>"),U=e.template("<span class=request-concurrency-field-help>"),We=e.template("<label class=request-concurrency-field><span class=request-concurrency-field-text><span class=request-concurrency-field-label></span></span><input class=request-concurrency-input type=number>"),Qe=e.template('<label class="request-concurrency-field request-concurrency-field-inline"><span class=request-concurrency-field-text><span class=request-concurrency-field-label></span></span><input type=checkbox>'),Ye=e.template("<label class=request-concurrency-field><span class=request-concurrency-field-text><span class=request-concurrency-field-label></span></span><select class=request-concurrency-input>"),Ve=e.template("<option>"),Ge=e.template("<div class=request-concurrency-config-title>Subagents"),Je=e.template("<p class=request-concurrency-config-help>A guard on how many child sessions exist at once, for host load and cost — not a model-request limit. A child waiting for a tool holds a permit but no provider slot, so a ceiling near the provider's concurrency throttles the fan-out below what the provider allows and adds a second queue. Set it well above the provider maximum, or leave it at 0 to turn the guard off. The live and calling counts are reported either way when the guard is on."),Ke=e.template("<div class=request-concurrency-config-title>Providers"),Xe=e.template("<p class=request-concurrency-config-help>How many requests may be sent to each provider at the same time. Anything beyond that waits in a queue rather than failing. Set this to the number of parallel requests your plan allows; a higher number is not served by the provider."),Ze=e.template("<p class=request-concurrency-config-help>The provider set comes from the plugin's options, so this dialog edits each maximum only. A maximum edited here applies to the running server and is discarded at the next start, so set a lasting maximum, and any add or remove, in the plugin options."),et=e.template('<div class=request-concurrency-provider-add><input class="request-concurrency-input request-concurrency-provider-add-id"type=text placeholder="provider ID"aria-label="New provider ID"><input class="request-concurrency-input request-concurrency-provider-add-max"type=number min=1 step=1 aria-label="New provider maximum"><button type=button class=request-concurrency-provider-add-button>Add provider'),X=e.template("<div class=request-concurrency-config-error>"),tt=e.template("<button type=button class=request-concurrency-provider-remove>Remove"),nt=e.template("<div class=request-concurrency-provider-row>"),rt=e.template("<div class=request-concurrency-status-unavailable>"),at=e.template("<span class=request-concurrency-config-notice>"),st=e.template("<div class=request-concurrency-config><p class=request-concurrency-config-intro>These settings decide how many requests may run at once and what happens when a provider is slow or stops answering. Save applies the change to the running server immediately. Only adding or removing a provider needs a restart.</p><div class=request-concurrency-config-title>Token budget</div><p class=request-concurrency-config-help>Some providers cap how much brand-new text you may send in a short burst — text they have not already cached from earlier turns. This allowance refills over time. When it is used up, new requests wait for it to refill instead of being rejected.</p><div class=request-concurrency-config-title>Admission</div><p class=request-concurrency-config-help>These decide how many requests run at once and in what order waiting ones are served. The context cap matters most for big fan-outs: it counts the full prompt of every running request, not just the new text, so many long conversations at once can overload a provider even when the request count is within its limit.</p><div class=request-concurrency-config-title>Circuit breaker</div><p class=request-concurrency-config-help>If a provider accepts a request but never answers, every request would sit until it times out and the queue would keep growing. The breaker notices repeated silent failures and stops sending new requests for a while, so the queue stays small and you see the problem quickly.</p><div class=request-concurrency-config-title>Behaviour</div><div class=request-concurrency-config-actions><button type=button class=request-concurrency-save>"),it=e.template("<div class=request-concurrency-config-group><div class=request-concurrency-config-subtitle>"),ot=e.template("<span class=request-concurrency-bar-items>"),ct=e.template('<button type=button class=request-concurrency-bar title="Open concurrency details"aria-label="Open concurrency details"><span class=request-concurrency-bar-label>Concurrency'),lt=e.template("<span class=request-concurrency-bar-muted>Status unavailable"),ut=e.template("<span class=request-concurrency-bar-queue>"),dt=e.template("<span class=request-concurrency-bar-item><span class=request-concurrency-bar-provider></span><span class=request-concurrency-bar-slots>"),pt=e.template("<span class=request-concurrency-bar-item><span class=request-concurrency-bar-provider>subagents</span><span>"),mt=e.template("<div class=request-concurrency-dialog><div class=request-concurrency-tabs role=tablist><button type=button role=tab>Queue</button><button type=button role=tab>Config"),gt=e.template("<div class=request-concurrency-status-unavailable>Settings unavailable");const ht="Status unavailable",ft={providers:[]};function Z(t){if(t===null)return{unavailable:!0,rows:[],transitions:[]};const n=B(t.subagents);return{unavailable:!1,rows:Ae(t),transitions:Me(t),...n?{subagents:n}:{}}}function ee(t){if(t===null)return{unavailable:!0,rows:[]};const n=B(t.subagents);return{unavailable:!1,rows:t.providers.map(O),...n?{subagents:n}:{}}}function te(t){return t===null?null:{providers:t.providers,transitions:[],...t.subagents?{subagents:t.subagents}:{}}}function H(t,n,s,r){return t==="dialog"&&!n?null:De(()=>s,r,t==="bar"?{method:"summary"}:{method:"status"})}function ne(t){const n=()=>Z(t.snapshot);return(()=>{var s=Re();return e.insert(s,e.createComponent(o.Show,{get when(){return!n().unavailable},get fallback(){return Fe()},get children(){return[e.createComponent(o.Show,{get when(){return n().rows.length>0},get children(){return je()}}),e.createComponent(o.For,{get each(){return n().rows},children:r=>(()=>{var a=Oe(),i=a.firstChild,c=i.nextSibling,h=c.firstChild,p=h.nextSibling,m=c.nextSibling,g=m.nextSibling,y=g.nextSibling,q=y.nextSibling;return e.insert(i,()=>r.providerID),e.insert(h,()=>r.active),e.insert(p,()=>` / ${r.max}`),e.insert(m,()=>r.queued),e.insert(g,(()=>{var f=e.memo(()=>r.tokensCapacity>0);return()=>f()?r.tokensLabel:"—"})()),e.insert(y,()=>r.utilization),e.insert(q,()=>r.demand),e.effect(f=>{var b=r.demandColor,v=r.providerID,C=`${r.active} of ${r.max} slots in use by ${r.sessions} ${r.sessions===1?"session":"sessions"}`,x=r.utilizationColor,l=r.demandColor,u=r.blockedLabel===""?`${r.queued} waiting`:`${r.queued} waiting (${r.blockedLabel})`,w=r.tokensColor,_=r.tokensCapacity>0?`${r.tokensAvailable} of ${r.tokensCapacity} new-context tokens available`:"No token budget configured",D=r.utilizationColor,A=r.demandColor;return b!==f.e&&e.setStyleProperty(a,"border-left-color",f.e=b),v!==f.t&&e.setAttribute(i,"title",f.t=v),C!==f.a&&e.setAttribute(c,"title",f.a=C),x!==f.o&&e.setStyleProperty(h,"color",f.o=x),l!==f.i&&e.setStyleProperty(m,"color",f.i=l),u!==f.n&&e.setAttribute(m,"title",f.n=u),w!==f.s&&e.setStyleProperty(g,"color",f.s=w),_!==f.h&&e.setAttribute(g,"title",f.h=_),D!==f.r&&e.setStyleProperty(y,"color",f.r=D),A!==f.d&&e.setStyleProperty(q,"color",f.d=A),f},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0,n:void 0,s:void 0,h:void 0,r:void 0,d:void 0}),a})()}),e.createComponent(o.Show,{get when(){return n().subagents},children:r=>(()=>{var a=Be(),i=a.firstChild,c=i.nextSibling;return e.insert(c,()=>r().label),e.effect(()=>e.setAttribute(c,"title",`${r().live} child sessions hold a permit (${r().calling} are calling the model, the rest are running a tool); ${r().queued} launches wait for a permit, which is a separate limit from the model-request queue`)),a})()}),e.createComponent(o.Show,{get when(){return n().transitions.length>0},get children(){var r=Ne();return r.firstChild,e.insert(r,e.createComponent(o.For,{get each(){return n().transitions},children:a=>(()=>{var i=He(),c=i.firstChild,h=c.nextSibling,p=h.nextSibling,m=p.nextSibling,g=m.nextSibling,y=g.nextSibling,q=y.firstChild,f=y.nextSibling;return e.insert(c,()=>a.time),e.insert(h,()=>a.kind),e.insert(p,()=>a.providerID),e.insert(m,()=>a.agent),e.insert(g,()=>a.reason),e.insert(q,()=>a.sessionLabel),e.insert(y,e.createComponent(o.Show,{get when(){return a.project!==""},get children(){var b=Ue();return e.insert(b,()=>` · ${a.project}`),b}}),null),e.insert(f,()=>`${a.active} active · ${a.queued} queued`),e.effect(b=>{var v=`request-concurrency-feed-kind is-${a.kind}`,C=a.providerID,x=a.project===""?a.sessionID:`${a.sessionID} · ${a.project}`;return v!==b.e&&e.className(h,b.e=v),C!==b.t&&e.setAttribute(p,"title",b.t=C),x!==b.a&&e.setAttribute(y,"title",b.a=x),b},{e:void 0,t:void 0,a:void 0}),i})()}),null),r}})]}})),s})()}function re(t,n,s){if(n.length===0)return s;const[r,...a]=n,i={...t},c=i[r];return i[r]=a.length===0?s:re(c,a,s),i}function S(t){return(()=>{var n=We(),s=n.firstChild,r=s.firstChild,a=s.nextSibling;return e.insert(r,()=>t.label),e.insert(s,e.createComponent(o.Show,{get when(){return t.help},get children(){var i=U();return e.insert(i,()=>t.help),i}}),null),e.addEventListener(a,"input",i=>{const c=Number(i.currentTarget.value);Number.isFinite(c)&&t.onChange(c)}),e.effect(()=>e.setAttribute(a,"step",t.step??1)),e.effect(()=>a.value=String(t.value)),n})()}function ae(t){return(()=>{var n=Qe(),s=n.firstChild,r=s.firstChild,a=s.nextSibling;return e.insert(r,()=>t.label),e.insert(s,e.createComponent(o.Show,{get when(){return t.help},get children(){var i=U();return e.insert(i,()=>t.help),i}}),null),e.addEventListener(a,"change",i=>t.onChange(i.currentTarget.checked)),e.effect(()=>a.checked=t.value),n})()}function yt(t){return(()=>{var n=Ye(),s=n.firstChild,r=s.firstChild,a=s.nextSibling;return e.insert(r,()=>t.label),e.insert(s,e.createComponent(o.Show,{get when(){return t.help},get children(){var i=U();return e.insert(i,()=>t.help),i}}),null),e.addEventListener(a,"change",i=>t.onChange(i.currentTarget.value)),e.insert(a,e.createComponent(o.For,{get each(){return t.options},children:i=>(()=>{var c=Ve();return e.insert(c,()=>i.label),e.effect(()=>c.value=i.value),c})()})),e.effect(()=>a.value=t.value),n})()}function F(t,n){return{...t,...n}}function se(t){return[Ge(),Je(),e.createComponent(S,{label:"Live child sessions",help:"A runaway guard, not a concurrency limit. A child running a tool counts here but not against the provider. 0 turns the guard off.",get value(){return t.max},onChange:n=>t.onChange(F({max:t.max,hostAware:t.hostAware},{max:n}))}),e.createComponent(ae,{label:"Host-aware ceiling",help:"When on, the machine's one-minute load average lowers the ceiling above, so a busy machine runs fewer child sessions than the maximum. When off, the maximum always applies.",get value(){return t.hostAware},onChange:n=>t.onChange(F({max:t.max,hostAware:t.hostAware},{hostAware:n}))})]}function ie(t,n){if(n.kind==="add"){const a=n.providerID.trim();if(a==="")throw new Error("A provider ID is required.");if(Object.hasOwn(t.providers,a))throw new Error(`Provider "${a}" is already configured.`);if(!Number.isInteger(n.max)||n.max<1)throw new Error("The maximum must be a positive integer.");return{providers:{...t.providers,[a]:n.max},tokens:{...t.tokens}}}const s={...t.providers},r={...t.tokens};return delete s[n.providerID],delete r[n.providerID],{providers:s,tokens:r}}function oe(t){return t!==null&&t.ok&&t.restartRequired}function ce(t){const[n,s]=o.createSignal(""),[r,a]=o.createSignal("1"),i=()=>t.setEditable??!0,c=()=>{t.onAdd(n(),Number(r()))&&(s(""),a("1"))};return[Ke(),Xe(),e.createComponent(o.Show,{get when(){return!i()},get children(){return Ze()}}),e.createComponent(o.For,{get each(){return Object.keys(t.providers)},children:h=>(()=>{var p=nt();return e.insert(p,e.createComponent(S,{label:`${h} · max concurrent`,get value(){return t.providers[h]},onChange:m=>t.onMaxChange(h,m)}),null),e.insert(p,e.createComponent(o.Show,{get when(){return i()},get children(){var m=tt();return e.addEventListener(m,"click",()=>t.onRemove(h)),e.setAttribute(m,"aria-label",`Remove ${h}`),e.setAttribute(m,"title",`Remove ${h}`),m}}),null),p})()}),e.createComponent(o.Show,{get when(){return i()},get children(){var h=et(),p=h.firstChild,m=p.nextSibling,g=m.nextSibling;return e.addEventListener(p,"input",y=>s(y.currentTarget.value)),e.addEventListener(m,"input",y=>a(y.currentTarget.value)),e.addEventListener(g,"click",c),e.effect(()=>p.value=n()),e.effect(()=>m.value=r()),h}}),e.createComponent(o.Show,{get when(){return t.error},get children(){var h=X();return e.insert(h,()=>t.error),h}})]}function le(t){const[n,s]=o.createSignal(null),[r,a]=o.createSignal([]),[i,c]=o.createSignal(""),[h,p]=o.createSignal(""),[m,g]=o.createSignal(!1),[y,q]=o.createSignal(!0),[f,b]=o.createSignal(null);o.createEffect(()=>{let l=!1;Promise.resolve().then(()=>t.client.config({})).then(u=>{l||(s(u),q(!1))}).catch(u=>{l||(a([`Could not read the plugin settings: ${u instanceof Error?u.message:String(u)}`]),q(!1))}),o.onCleanup(()=>{l=!0})});const v=(l,u)=>{const w=n();w&&(s(re(w,l,u)),c(""))},C=l=>{const u=n();if(!u)return!1;try{const w=ie({providers:u.providers,tokens:u.tokens},l);return s({...u,providers:w.providers,tokens:w.tokens}),p(""),c(""),!0}catch(w){return p(w instanceof Error?w.message:String(w)),!1}},x=async()=>{const l=n();if(l){g(!0),a([]),c("");try{const u=await t.client.save(l);b(u),u.ok?c(u.restartRequired?"Saved. Changing the provider set needs a restart; reopen this dialog to edit the saved set.":"Saved and applied to the running server."):a(u.errors)}catch(u){b(null),a([`The save request failed: ${u instanceof Error?u.message:String(u)}`])}finally{g(!1)}}};return[e.createComponent(o.Show,{get when(){return n()},get fallback(){return(()=>{var l=rt();return e.insert(l,()=>y()?"Loading settings…":"Settings unavailable"),l})()},children:l=>(()=>{var u=st(),w=u.firstChild,_=w.nextSibling,D=_.nextSibling,A=D.nextSibling,pe=A.nextSibling,k=pe.nextSibling,me=k.nextSibling,P=me.nextSibling,T=P.nextSibling,z=T.firstChild;return e.insert(u,e.createComponent(ce,{get providers(){return l().providers},onMaxChange:(d,$)=>v(["providers",d],$),onRemove:d=>C({kind:"remove",providerID:d}),onAdd:(d,$)=>C({kind:"add",providerID:d,max:$}),get error(){return h()},get setEditable(){return l().providerSetEditable}}),_),e.insert(u,e.createComponent(o.For,{get each(){return Object.keys(l().tokens)},children:d=>(()=>{var $=it(),ge=$.firstChild;return e.insert(ge,d),e.insert($,e.createComponent(S,{label:"Capacity",help:"Brand-new tokens that may be sent in one burst before requests have to wait. Use the provider's documented burst allowance, for example 500000.",get value(){return l().tokens[d].capacity},onChange:L=>v(["tokens",d,"capacity"],L)}),null),e.insert($,e.createComponent(S,{label:"Refill per minute",help:"How many brand-new tokens become available again each minute. Use the provider's documented refill rate, for example 500000 per minute.",get value(){return l().tokens[d].refillPerMinute},onChange:L=>v(["tokens",d,"refillPerMinute"],L)}),null),e.insert($,e.createComponent(S,{label:"Safety factor",step:.05,help:"How much to over-estimate a request before charging it. 1.1 adds a 10% margin, so the allowance is reached slightly early rather than exceeded.",get value(){return l().tokens[d].safetyFactor},onChange:L=>v(["tokens",d,"safetyFactor"],L)}),null),$})()}),A),e.insert(u,e.createComponent(S,{label:"Context in flight (tokens)",help:"The sum of the full prompts of all running requests. A request waits if sending it would push that total over this number. 0 turns the cap off.",get value(){return l().scheduler.contextCapacity},onChange:d=>v(["scheduler","contextCapacity"],d)}),k),e.insert(u,e.createComponent(S,{label:"Context ceiling (tokens)",help:"The largest value the context cap above may grow back to after a stall. The cap shrinks only when the breaker opens, then grows back in quarters on clean completions. 0 keeps the cap fixed at the value above.",get value(){return l().scheduler.contextCeiling},onChange:d=>v(["scheduler","contextCeiling"],d)}),k),e.insert(u,e.createComponent(S,{label:"Reserve share",step:.05,help:"The part of the token budget that small requests may not use, so a large request is not blocked by a stream of small ones. 0.25 keeps 25% free.",get value(){return l().scheduler.reserveShare},onChange:d=>v(["scheduler","reserveShare"],d)}),k),e.insert(u,e.createComponent(S,{label:"Small-request share",step:.05,help:"A request whose cost is at most this fraction of the budget counts as small and must leave the reserve alone. Anything larger may use the reserve.",get value(){return l().scheduler.smallShare},onChange:d=>v(["scheduler","smallShare"],d)}),k),e.insert(u,e.createComponent(S,{label:"Queue aging (ms)",help:"After this many milliseconds a waiting request stops respecting the reserve, so a large request cannot be blocked forever by smaller ones.",get value(){return l().scheduler.agingMs},onChange:d=>v(["scheduler","agingMs"],d)}),k),e.insert(u,e.createComponent(S,{label:"Queue deadline (ms)",help:"How long a request may wait before the plugin gives up and reports a queue timeout. 0 waits as long as needed. Note that the client already abandons a request after 300000 ms, so a larger deadline never fires.",get value(){return l().scheduler.queueDeadlineMs},onChange:d=>v(["scheduler","queueDeadlineMs"],d)}),k),e.insert(u,e.createComponent(S,{label:"Auxiliary lease (ms)",help:"How long a title, compaction, or generate request may hold a slot with no response before the plugin frees it. Keep it above the client's 300000 ms header timeout so a request the client still considers alive is never freed; a shorter value recovers faster from a dead auxiliary request. 0 turns the lease off, so an auxiliary request that fails before its response headers holds its slot until the session goes idle.",get value(){return l().scheduler.auxiliaryLeaseMs},onChange:d=>v(["scheduler","auxiliaryLeaseMs"],d)}),k),e.insert(u,e.createComponent(S,{label:"Stalls before opening",help:"How many failed attempts in a row, with no response at all, open the breaker. 3 gives the provider three chances.",get value(){return l().scheduler.breaker.threshold},onChange:d=>v(["scheduler","breaker","threshold"],d)}),P),e.insert(u,e.createComponent(S,{label:"Cooldown (ms)",help:"How long the breaker stays open. After this, one test request is allowed: if it succeeds the breaker closes, if it stalls the breaker reopens.",get value(){return l().scheduler.breaker.cooldownMs},onChange:d=>v(["scheduler","breaker","cooldownMs"],d)}),P),e.insert(u,e.createComponent(yt,{label:"When open",help:"fail fast: new requests are rejected immediately, so you notice the outage now. wait: they stay queued and resume when the cooldown ends.",get value(){return l().scheduler.breaker.mode},options:[{value:"fail",label:"fail fast"},{value:"wait",label:"wait for cooldown"}],onChange:d=>v(["scheduler","breaker","mode"],d)}),P),e.insert(u,e.createComponent(se,{get max(){return l().subagents.max},get hostAware(){return l().subagents.hostAware},onChange:d=>{v(["subagents","hostAware"],d.hostAware),v(["subagents","max"],d.max)}}),P),e.insert(u,e.createComponent(ae,{label:"Adaptive request width",help:"When on, the number of concurrent requests is halved after a capacity failure (a concurrency 429, a transport failure, or a 5xx) and raised by one after four successful requests in a row. A burst-protection 429 pauses the token bucket instead. When off, the provider maximum above is always used.",get value(){return l().adaptive},onChange:d=>v(["adaptive"],d)}),T),e.addEventListener(z,"click",x),e.insert(z,()=>m()?"Saving…":"Save"),e.insert(T,e.createComponent(o.Show,{get when(){return i()},get children(){var d=at();return e.insert(d,i),d}}),null),e.effect(()=>z.disabled=m()||oe(f())),u})()}),e.createComponent(o.For,{get each(){return r()},children:l=>(()=>{var u=X();return e.insert(u,l),u})()})]}function ue(t){const n=()=>ee(t.summary);return e.createComponent(o.Show,{get when(){return n().unavailable||n().rows.length>0},get children(){var s=ct();return s.firstChild,e.addEventListener(s,"click",()=>t.onOpen()),e.insert(s,e.createComponent(o.Show,{get when(){return!n().unavailable},get fallback(){return lt()},get children(){var r=ot();return e.insert(r,e.createComponent(o.For,{get each(){return n().rows},children:a=>(()=>{var i=dt(),c=i.firstChild,h=c.nextSibling;return e.insert(c,()=>a.providerID),e.insert(h,()=>a.slotLabel),e.insert(i,e.createComponent(o.Show,{get when(){return a.queued>0},get children(){var p=ut();return e.insert(p,()=>a.queueLabel),e.effect(m=>{var g=a.demandColor,y=a.title;return g!==m.e&&e.setStyleProperty(p,"color",m.e=g),y!==m.t&&e.setAttribute(p,"title",m.t=y),m},{e:void 0,t:void 0}),p}}),null),e.effect(p=>{var m=a.utilizationColor,g=a.title;return m!==p.e&&e.setStyleProperty(h,"color",p.e=m),g!==p.t&&e.setAttribute(h,"title",p.t=g),p},{e:void 0,t:void 0}),i})()}),null),e.insert(r,e.createComponent(o.Show,{get when(){return n().subagents},children:a=>(()=>{var i=pt(),c=i.firstChild,h=c.nextSibling;return e.insert(h,()=>a().label),e.effect(()=>e.setAttribute(i,"title",`${a().live} child sessions hold a permit (${a().calling} calling the model); ${a().queued} launches wait for a permit`)),i})()}),null),r}}),null),s}})}function bt(t){const n=E.usePlugin(),[s,r]=o.createSignal("queue"),[a,i]=o.createSignal(te(t.summary()));return o.createEffect(()=>{const c=t.statusClient;if(!c)return;const h=H("dialog",!0,c,p=>i(p));o.onCleanup(()=>h?.())}),e.createComponent(n.ui.Dialog,{title:"Concurrency",size:"x-large",get children(){var c=mt(),h=c.firstChild,p=h.firstChild,m=p.nextSibling;return e.addEventListener(p,"click",()=>r("queue")),e.addEventListener(m,"click",()=>r("config")),e.insert(c,e.createComponent(o.Show,{get when(){return s()==="queue"},get children(){return e.createComponent(ne,{get snapshot(){return a()}})}}),null),e.insert(c,e.createComponent(o.Show,{get when(){return s()==="config"},get children(){return e.createComponent(o.Show,{get when(){return t.client},get fallback(){return gt()},children:g=>e.createComponent(le,{get client(){return g()}})})}}),null),e.effect(g=>{var y=s()==="queue",q=`request-concurrency-tab${s()==="queue"?" is-active":""}`,f=s()==="config",b=`request-concurrency-tab${s()==="config"?" is-active":""}`;return y!==g.e&&e.setAttribute(p,"aria-selected",g.e=y),q!==g.t&&e.className(p,g.t=q),f!==g.a&&e.setAttribute(m,"aria-selected",g.a=f),b!==g.o&&e.className(m,g.o=b),g},{e:void 0,t:void 0,a:void 0,o:void 0}),c}})}function de(){const t=E.usePlugin(),[n,s]=o.createSignal(ft),[r,a]=o.createSignal(!1),[i,c]=o.createSignal(null),[h,p]=o.createSignal(null);o.createEffect(()=>{const g=t.servers.list().map(b=>t.servers.get(b)),y=g.find(b=>b?.builtin)??g.find(Boolean);if(!y)return;c(y.client.rpc(V));const q=y.client.rpc(V);p(q);const f=H("bar",!0,q,b=>{s(b),a(!0)});o.onCleanup(()=>f?.())});const m=()=>{t.dialogs.open(()=>e.createComponent(bt,{summary:n,get client(){return i()},get statusClient(){return h()}}))};return e.createComponent(o.Show,{get when(){return r()},get children(){return e.createComponent(ue,{get summary(){return n()},onOpen:m})}})}const vt=E.Plugin.define({setup(t){t.add(E.Slot,{at:"window.bottom",render:()=>e.createComponent(de,{})}),t.add(E.Style,he+fe)}});exports.ConfigForm=le;exports.ProvidersSection=ce;exports.STATUS_UNAVAILABLE=ht;exports.StatusBar=de;exports.StatusBarBody=ue;exports.StatusBody=ne;exports.SubagentsSection=se;exports.barStateFrom=ee;exports.default=vt;exports.editedProviders=ie;exports.editedSubagents=F;exports.saveDisabled=oe;exports.seedSnapshot=te;exports.startSubscription=H;exports.statusBodyState=Z;
