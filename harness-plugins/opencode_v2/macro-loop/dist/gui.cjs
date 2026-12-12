"use strict";Object.defineProperties(exports,{__esModule:{value:!0},[Symbol.toStringTag]:{value:"Module"}});const t=require("solid-js/web"),i=require("solid-js"),b=require("@opencode/plugin/gui");require("node:child_process");require("node:fs");require("node:os");require("node:path");const A=`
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
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) 5em 3.5em 5em minmax(0, 1.6fr) minmax(0, 2fr);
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
`;function I(e,r){return`${Math.min(e+1,r)}/${r}`}function M(e){const r=Math.max(0,Math.round(e/1e3)),o=Math.floor(r/3600),a=Math.floor(r%3600/60),l=r%60;return o>0?`${o}h ${a}m`:a>0?`${a}m ${l}s`:`${l}s`}const P="—",x="Status unavailable";function k(e){return e===null?{health:"red",text:x}:{health:e.health,text:e.text}}function E(e,r){if(e.heartbeatAt===null)return"none";const o=Date.parse(e.heartbeatAt);return Number.isNaN(o)?"unknown":M(Math.max(0,r-o))}async function B(e,r,o){return Promise.all(r.entries.map(async a=>{const l=await e.stats({run:a.runId,repo:a.repo});return{runId:a.runId,repo:a.repo,liveness:a.liveness,position:I(a.stepIndex,a.totalSteps),heartbeatAge:E(a,r.now),stats:"text"in l?l.summary:P,hint:o[a.runId]??null}}))}const n={type:"object",additionalProperties:!0},L={type:"object",properties:{},additionalProperties:!1},h={type:"string"},R={id:"macro-loop",methods:{run:{input:{type:"object",properties:{spec:h,agent:h,repo:h,originSessionID:{type:["string","null"]},params:{type:"object",additionalProperties:h}},required:["spec","agent"],additionalProperties:!1},output:{type:"object",properties:{runId:h},required:["runId"],additionalProperties:!1}},status:{input:n,output:n},list:{input:n,output:n},pause:{input:n,output:n},stop:{input:n,output:n},resume:{input:n,output:n},answer:{input:n,output:n},logs:{input:n,output:n},stats:{input:n,output:n},registry:{input:n,output:n},summary:{input:n,output:n},runs:{input:n,output:n}},events:{changed:{schema:L}}};var T=t.template('<button type=button class=macro-loop-bar title="Open macro loop details"aria-label="Open macro loop details"><span class=macro-loop-bar-label>Macro loop</span><span class=macro-loop-bar-status>'),q=t.template("<div class=macro-loop-flyout-header aria-hidden=true><span>Run</span><span>Repository</span><span>Liveness</span><span>Position</span><span>Heartbeat</span><span>Statistics</span><span>Recovery"),F=t.template("<div class=macro-loop-flyout>"),N=t.template("<div class=macro-loop-flyout-empty>No macro runs"),O=t.template("<div class=macro-loop-flyout-row><span class=macro-loop-flyout-run></span><span class=macro-loop-flyout-repo></span><span class=macro-loop-flyout-liveness></span><span class=macro-loop-flyout-position></span><span class=macro-loop-flyout-heartbeat></span><span class=macro-loop-flyout-stats></span><span class=macro-loop-flyout-hint>"),j=t.template("<div class=macro-loop-flyout-unavailable>Loading…"),z=t.template("<div class=macro-loop-flyout-unavailable>");const S=5e3;function y(e,r,o=S){let a=!1,l=0;const p=async()=>{const u=++l;try{const s=await e();!a&&u===l&&r(s)}catch{!a&&u===l&&r(null)}};p();const c=setInterval(()=>{p()},o);return()=>{a=!0,clearInterval(c)}}function w(e){const r=()=>k(e.summary);return(()=>{var o=T(),a=o.firstChild,l=a.nextSibling;return t.addEventListener(o,"click",()=>e.onOpen()),t.insert(l,()=>r().text),t.effect(()=>t.setAttribute(o,"data-health",r().health)),o})()}function _(e){return(()=>{var r=F();return t.insert(r,t.createComponent(i.Show,{get when(){return e.rows.length>0},get fallback(){return N()},get children(){return[q(),t.createComponent(i.For,{get each(){return e.rows},children:o=>(()=>{var a=O(),l=a.firstChild,p=l.nextSibling,c=p.nextSibling,u=c.nextSibling,s=u.nextSibling,d=s.nextSibling,g=d.nextSibling;return t.insert(l,()=>o.runId),t.insert(p,()=>o.repo),t.insert(c,()=>o.liveness),t.insert(u,()=>o.position),t.insert(s,()=>o.heartbeatAge),t.insert(d,()=>o.stats),t.insert(g,()=>o.hint??""),t.effect(f=>{var m=o.liveness,v=o.repo;return m!==f.e&&t.setAttribute(a,"data-liveness",f.e=m),v!==f.t&&t.setAttribute(p,"title",f.t=v),f},{e:void 0,t:void 0}),a})()})]}})),r})()}function $(e){const[r,o]=i.createSignal([]),[a,l]=i.createSignal(!1),[p,c]=i.createSignal(!1);return i.createEffect(()=>{const u=y(async()=>{const s=await e.client.runs({});return B(e.client,s.report,s.hints)},s=>{c(s===null),o(s??[]),l(!0)});i.onCleanup(u)}),t.createComponent(i.Show,{get when(){return a()},get fallback(){return j()},get children(){return t.createComponent(i.Show,{get when(){return!p()},get fallback(){return(()=>{var u=z();return t.insert(u,x),u})()},get children(){return t.createComponent(_,{get rows(){return r()}})}})}})}function C(){const e=b.usePlugin(),[r,o]=i.createSignal(null),[a,l]=i.createSignal(!1),[p,c]=i.createSignal(null);i.createEffect(()=>{const s=e.servers.list().map(m=>e.servers.get(m)),d=s.find(m=>m?.builtin)??s.find(Boolean);if(!d)return;const g=d.client.rpc(R);c(g);const f=y(()=>g.summary({}),m=>{o(m),l(!0)});i.onCleanup(f)});const u=()=>{const s=p();s!==null&&e.dialogs.open(d=>t.createComponent(e.ui.Dialog,{title:"Macro loop",size:"x-large",get footer(){return t.createComponent(e.ui.Button,{get onClick(){return d.close},children:"Close"})},get children(){return t.createComponent($,{client:s})}}))};return t.createComponent(i.Show,{get when(){return a()},get children(){return t.createComponent(w,{get summary(){return r()},onOpen:u})}})}const D=b.Plugin.define({setup(e){e.add(b.Slot,{at:"window.bottom",render:()=>t.createComponent(C,{})}),e.add(b.Style,A)}});exports.REFETCH_INTERVAL_MS=S;exports.StatusBar=C;exports.StatusBarBody=w;exports.StatusFlyout=$;exports.StatusFlyoutBody=_;exports.default=D;exports.startPolling=y;
