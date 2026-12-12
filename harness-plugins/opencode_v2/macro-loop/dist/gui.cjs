"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const t=require("solid-js/web"),u=require("solid-js"),g=require("@opencode/plugin/gui");require("node:child_process");require("node:fs");require("node:os");require("node:path");const B=`
.macro-loop-bar {
  display: flex;
  align-items: center;
  gap: 8px;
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

.macro-loop-bar:hover {
  background: rgba(127, 127, 127, 0.12);
}

.macro-loop-bar:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}

.macro-loop-bar::after {
  content: "›";
  margin-left: auto;
  font-size: 14px;
  line-height: 1;
  opacity: 0.4;
}

.macro-loop-bar-label {
  flex: none;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.macro-loop-bar-status {
  min-width: 0;
  overflow: hidden;
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.macro-loop-bar[data-health="green"]::before,
.macro-loop-bar[data-health="amber"]::before,
.macro-loop-bar[data-health="red"]::before {
  content: "";
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.macro-loop-bar[data-health="green"]::before {
  background: hsl(145 60% 42%);
}

.macro-loop-bar[data-health="amber"]::before {
  background: hsl(38 90% 55%);
}

.macro-loop-bar[data-health="red"]::before {
  background: hsl(0 70% 55%);
}

.macro-loop-flyout {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 62vh;
  padding: 8px 4px 12px;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.45;
}

.macro-loop-flyout-empty,
.macro-loop-flyout-unavailable {
  padding: 8px 4px;
  font-style: italic;
  opacity: 0.65;
}

.macro-loop-flyout-header,
.macro-loop-flyout-row {
  display: grid;
  grid-template-columns:
    minmax(0, 1fr)
    minmax(0, 1.4fr)
    minmax(0, 0.8fr)
    minmax(0, 1.1fr)
    minmax(0, 0.7fr)
    minmax(0, 1.6fr)
    minmax(0, 2fr);
  column-gap: 10px;
  align-items: baseline;
}

.macro-loop-flyout-header {
  padding: 0 8px 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.55;
}

.macro-loop-flyout-row {
  padding: 4px 8px;
  border-left: 2px solid transparent;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.06);
}

.macro-loop-flyout-row[data-liveness="stalled"],
.macro-loop-flyout-row[data-liveness="unregistered"] {
  border-left-color: hsl(38 90% 55%);
}

.macro-loop-flyout-row[data-liveness="live"] {
  border-left-color: hsl(145 60% 42%);
}

.macro-loop-flyout-run,
.macro-loop-flyout-repo,
.macro-loop-flyout-stats,
.macro-loop-flyout-hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.macro-loop-flyout-run {
  font-weight: 600;
}

.macro-loop-flyout-repo,
.macro-loop-flyout-hint {
  opacity: 0.75;
}

.macro-loop-flyout-liveness,
.macro-loop-flyout-position,
.macro-loop-flyout-heartbeat {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.macro-loop-flyout-stats {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
`;function L(o,a){return`${Math.min(o+1,a)}/${a}`}function R(o){const a=Math.max(0,Math.round(o/1e3)),e=Math.floor(a/3600),n=Math.floor(a%3600/60),l=a%60;return e>0?`${e}h ${n}m`:n>0?`${n}m ${l}s`:`${l}s`}const T="—",_="Status unavailable";function q(o){return o===null?{health:"red",text:_}:{health:o.health,text:o.text}}function F(o){const a=L(o.stepIndex,o.totalSteps),e=o.currentStep?.loopIteration;return e===void 0?a:`iteration ${e} · ${a}`}function N(o,a){if(o.heartbeatAt===null)return"none";const e=Date.parse(o.heartbeatAt);return Number.isNaN(e)?"unknown":R(Math.max(0,a-e))}async function O(o,a,e){return Promise.all(a.entries.map(async n=>{const l=await o.stats({run:n.runId,repo:n.repo});return{runId:n.runId,repo:n.repo,liveness:n.liveness,position:F(n),heartbeatAge:N(n,a.now),stats:"text"in l?l.summary:T,hint:e[n.runId]??null}}))}const r={type:"object",additionalProperties:!0},j={type:"object",properties:{},additionalProperties:!1},b={type:"string"},z={id:"macro-loop",methods:{run:{input:{type:"object",properties:{spec:b,agent:b,repo:b,originSessionID:{type:["string","null"]},params:{type:"object",additionalProperties:b}},required:["spec","agent"],additionalProperties:!1},output:{type:"object",properties:{runId:b},required:["runId"],additionalProperties:!1}},status:{input:r,output:r},list:{input:r,output:r},pause:{input:r,output:r},stop:{input:r,output:r},resume:{input:r,output:r},answer:{input:r,output:r},logs:{input:r,output:r},stats:{input:r,output:r},registry:{input:r,output:r},summary:{input:r,output:r},runs:{input:r,output:r}},events:{changed:{schema:j}}};var D=t.template('<button type=button class=macro-loop-bar title="Open macro loop details"aria-label="Open macro loop details"><span class=macro-loop-bar-label>Macro loop</span><span class=macro-loop-bar-status>'),H=t.template("<div class=macro-loop-flyout-header aria-hidden=true><span>Run</span><span>Repository</span><span>Liveness</span><span>Position</span><span>Heartbeat</span><span>Statistics</span><span>Recovery"),U=t.template("<div class=macro-loop-flyout>"),V=t.template("<div class=macro-loop-flyout-empty>No macro runs"),J=t.template("<div class=macro-loop-flyout-row><span class=macro-loop-flyout-run></span><span class=macro-loop-flyout-repo></span><span class=macro-loop-flyout-liveness></span><span class=macro-loop-flyout-position></span><span class=macro-loop-flyout-heartbeat></span><span class=macro-loop-flyout-stats></span><span class=macro-loop-flyout-hint>"),Y=t.template("<div class=macro-loop-flyout-unavailable>Loading…"),G=t.template("<div class=macro-loop-flyout-unavailable>");const I=5e3;function v(o,a,e=I){let n=!1,l=0;const c=async()=>{const p=++l;try{const i=await o();!n&&p===l&&a(i)}catch{!n&&p===l&&a(null)}};c();const d=setInterval(()=>{c()},e);return()=>{n=!0,clearInterval(d)}}function M(o){const a=()=>q(o.summary);return(()=>{var e=D(),n=e.firstChild,l=n.nextSibling;return t.addEventListener(e,"click",()=>o.onOpen()),t.insert(l,()=>a().text),t.effect(()=>t.setAttribute(e,"data-health",a().health)),e})()}function P(o){return(()=>{var a=U();return t.insert(a,t.createComponent(u.Show,{get when(){return o.rows.length>0},get fallback(){return V()},get children(){return[H(),t.createComponent(u.For,{get each(){return o.rows},children:e=>(()=>{var n=J(),l=n.firstChild,c=l.nextSibling,d=c.nextSibling,p=d.nextSibling,i=p.nextSibling,m=i.nextSibling,h=m.nextSibling;return t.insert(l,()=>e.runId),t.insert(c,()=>e.repo),t.insert(d,()=>e.liveness),t.insert(p,()=>e.position),t.insert(i,()=>e.heartbeatAge),t.insert(m,()=>e.stats),t.insert(h,()=>e.hint??""),t.effect(s=>{var f=e.liveness,y=e.runId,x=e.repo,S=e.liveness,w=e.position,C=e.heartbeatAge,A=e.stats,$=e.hint??void 0;return f!==s.e&&t.setAttribute(n,"data-liveness",s.e=f),y!==s.t&&t.setAttribute(l,"title",s.t=y),x!==s.a&&t.setAttribute(c,"title",s.a=x),S!==s.o&&t.setAttribute(d,"title",s.o=S),w!==s.i&&t.setAttribute(p,"title",s.i=w),C!==s.n&&t.setAttribute(i,"title",s.n=C),A!==s.s&&t.setAttribute(m,"title",s.s=A),$!==s.h&&t.setAttribute(h,"title",s.h=$),s},{e:void 0,t:void 0,a:void 0,o:void 0,i:void 0,n:void 0,s:void 0,h:void 0}),n})()})]}})),a})()}function k(o){const[a,e]=u.createSignal([]),[n,l]=u.createSignal(!1),[c,d]=u.createSignal(!1);return u.createEffect(()=>{const p=v(async()=>{const i=await o.client.runs({});return O(o.client,i.report,i.hints)},i=>{d(i===null),e(i??[]),l(!0)});u.onCleanup(p)}),t.createComponent(u.Show,{get when(){return n()},get fallback(){return Y()},get children(){return t.createComponent(u.Show,{get when(){return!c()},get fallback(){return(()=>{var p=G();return t.insert(p,_),p})()},get children(){return t.createComponent(P,{get rows(){return a()}})}})}})}function E(){const o=g.usePlugin(),[a,e]=u.createSignal(null),[n,l]=u.createSignal(!1),[c,d]=u.createSignal(null);u.createEffect(()=>{const i=o.servers.list().map(f=>o.servers.get(f)),m=i.find(f=>f?.builtin)??i.find(Boolean);if(!m)return;const h=m.client.rpc(z);d(h);const s=v(()=>h.summary({}),f=>{e(f),l(!0)});u.onCleanup(s)});const p=()=>{const i=c();i!==null&&o.dialogs.open(m=>t.createComponent(o.ui.Dialog,{title:"Macro loop",size:"x-large",get footer(){return t.createComponent(o.ui.Button,{get onClick(){return m.close},children:"Close"})},get children(){return t.createComponent(k,{client:i})}}))};return t.createComponent(u.Show,{get when(){return n()},get children(){return t.createComponent(M,{get summary(){return a()},onOpen:p})}})}const K=g.Plugin.define({setup(o){o.add(g.Slot,{at:"window.bottom",render:()=>t.createComponent(E,{})}),o.add(g.Style,B)}});exports.REFETCH_INTERVAL_MS=I;exports.StatusBar=E;exports.StatusBarBody=M;exports.StatusFlyout=k;exports.StatusFlyoutBody=P;exports.default=K;exports.startPolling=v;
