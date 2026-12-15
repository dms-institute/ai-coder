import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {timingSafeEqual} from "node:crypto";

const home = os.homedir();
const t3 = path.join(home, ".t3");
const codexId = process.env.AICODER_USAGE_CODEX_ID ?? ""; // provider instance id of the ChatGPT account to report
const codexHome = process.env.AICODER_USAGE_CODEX_HOME ?? path.join(home, ".codex");
const codex = path.join(home, ".local/share/mise/command-wrappers/bin/codex");
const key = (await fs.readFile(path.join(t3, "aicoder-users/usage-bridge.key"), "utf8")).trim();
const codexUsage = "https://chatgpt.com/backend-api/wham/usage";
const jsonFile = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
async function cliCall(command, args, env, run) {
  const child = spawn(command, args, {env, cwd:home, stdio:["pipe","pipe","ignore"]});
  const lines = createInterface({input:child.stdout});
  const pending = new Map();
  let serial = 0;
  const fail = () => {for (const next of pending.values()) next.reject(Error("Provider CLI closed"));};
  child.on("error",fail);
  child.stdin.on("error",fail);
  child.on("exit",fail);
  lines.on("line",line=>{
    let response;
    try {response=JSON.parse(line);} catch {return;}
    const next=pending.get(response.id);
    if (!next) return;
    pending.delete(response.id);
    if (response.error) next.reject(Error("Provider rejected "+next.method));
    else next.resolve(response.result);
  });
  const send = (message) => child.stdin.write(JSON.stringify(message)+"\n");
  const request = (method, params, version) => new Promise((resolve,reject)=>{
    const id=++serial;
    pending.set(id,{resolve,reject,method});
    send({...(version?{jsonrpc:version}:{}),id,method,params});
  });
  const timer=setTimeout(()=>{fail(); child.kill();},11000);
  try {return await run(request,send);}
  finally {clearTimeout(timer); lines.close(); child.kill();}
}

const memo = new Map();
function cached(id, build, ttl=45_000) {
  const prior=memo.get(id);
  if (prior?.until>Date.now()) return prior.result;
  const result=Promise.resolve().then(build).catch(error=>{memo.delete(id);throw error;});
  memo.set(id,{result,until:Date.now()+ttl});
  return result;
}

async function codexAccount() {
  const {tokens}=await jsonFile(path.join(codexHome,"auth.json"));
  const identity=JSON.parse(Buffer.from(tokens.id_token.split(".")[1],"base64url").toString("utf8"));
  return {id:codexId,auth_index:codexId,email:identity.email,provider:"codex",
    id_token:{chatgpt_account_id:tokens.account_id,chatgpt_plan_type:identity["https://api.openai.com/auth"]?.chatgpt_plan_type}};
}

function codexLimits() {
  return cached(codexId+":usage",()=>cliCall(codex,["app-server","--listen","stdio://"],
    {...process.env,CODEX_HOME:codexHome},async(request,send)=>{
      await request("initialize",{clientInfo:{name:"aicoder-subscription-usage",version:"1.0.0"}});
      send({method:"initialized"});
      const {rateLimits,rateLimitsByLimitId}=await request("account/rateLimits/read",null);
      const selected=rateLimitsByLimitId?.codex??rateLimits;
      if (!selected) throw Error("Codex did not return usage limits");
      const window=(w)=>w?{used_percent:w.usedPercent,reset_at:w.resetsAt,limit_window_seconds:(w.windowDurationMins??0)*60}:null;
      return {plan_type:selected.planType,rate_limit:{primary_window:window(selected.primary),secondary_window:window(selected.secondary)}};
    }));
}

function reply(res,status,value) {
  res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"});
  res.end(JSON.stringify(value));
}
const allowed=Buffer.from("Bearer "+key);
const server=http.createServer(async(req,res)=>{
  const authorization=Buffer.from(req.headers.authorization??"");
  if (authorization.length!==allowed.length || !timingSafeEqual(authorization,allowed)) return reply(res,401,{});
  try {
    if(req.method==="GET" && req.url==="/v0/management/auth-files") {
      const all=await Promise.allSettled([codexAccount()]);
      return reply(res,200,{files:all.flatMap(x=>x.status==="fulfilled"?[x.value]:[])});
    }
    if(req.method!=="POST" || req.url!=="/v0/management/api-call") return reply(res,404,{});
    let body="";
    for await(const chunk of req) {
      body+=chunk;
      if(body.length>8192) return reply(res,413,{});
    }
    const {auth_index:id,url,method}=JSON.parse(body);
    let data;
    if(id===codexId && method==="GET" && url===codexUsage) data=await codexLimits();
    else return reply(res,200,{status_code:404,body:"{}"});
    return reply(res,200,{status_code:200,body:JSON.stringify(data)});
  } catch (error) {
    console.error("Usage read failed:",error.message);
    return reply(res,502,{error:"Usage provider unavailable"});
  }
});
server.listen(3793,"127.0.0.1");
