import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { lastUserText, observeText } from '../src/lib/transcript.js';
import { recordRequest, readRequest, listRequests, purgeExpired, retentionStart } from '../src/repo/requests.js';
import { migrate, now } from '../src/lib/db.js';
import { listAudit } from '../src/repo/audit.js';
import type { Env } from '../src/types.js';
import { handleAdmin } from '../src/api/admin.js';
import gateway from '../src/index.js';
import { sha256Hex } from '../src/lib/crypto.js';

describe('请求正文', () => {
  const input = () => lastUserText([{role:'system',content:'hidden'},{role:'user',content:[{type:'text',text:'你好'},{type:'tool_result',text:'hidden'}]}]);
  it('只记录可见文本，不修改返回值', async () => {
    const raw = JSON.stringify({ choices:[{message:{content:'回答',reasoning_content:'private'}}] });
    const save = vi.fn();
    expect(await observeText(new Response(raw),input(),save).text()).toBe(raw);
    expect(save).toHaveBeenCalledWith({user:'你好',assistant:'回答',partial:false});
  });
  it('按字节分块的 SSE 仍可读取，不采集推理或工具参数', async () => {
    const raw = 'data: {"choices":[{"delta":{"content":"好","tool_calls":[{}],"reasoning_content":"no"}}]}\r\n\r\ndata: [DONE]\n\n';
    const stream = new ReadableStream<Uint8Array>({start(c){ for(const b of new TextEncoder().encode(raw)) c.enqueue(Uint8Array.of(b)); c.close(); }});
    const save = vi.fn();
    expect(await observeText(new Response(stream,{headers:{'content-type':'text/event-stream'}}),input(),save).text()).toBe(raw);
    expect(save).toHaveBeenCalledWith({user:'你好',assistant:'好',partial:false});
  });
  it('超长帧不落库为原始 JSON，中断标为部分', async () => {
    const save = vi.fn();
    const raw = 'data: '+ 'x'.repeat(90000)+'\n';
    await observeText(new Response(raw,{headers:{'content-type':'text/event-stream'}}),input(),save).text();
    expect(save).toHaveBeenCalledWith({user:'你好',assistant:'',partial:true});
    const long = lastUserText([{role:'user',content:'a'.repeat(8193)}]);
    expect(long.user.length).toBe(8192); expect(long.partial).toBe(true);
  });
  it('客户端取消时结束观察', async () => {
    const save = vi.fn(); const res = observeText(new Response(new ReadableStream()),input(),save);
    await res.body!.cancel(); expect(save).toHaveBeenCalledTimes(1); expect(save.mock.calls[0]?.[0].partial).toBe(true);
  });
});

function database() {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  const stmt = (query:string, args:any[] = []):any => ({
    bind:(...values:any[])=>stmt(query,values), run:()=>sql.prepare(query).run(...args),
    first:()=>sql.prepare(query).get(...args), all:()=>({results:sql.prepare(query).all(...args)}),
  });
  const env = { DB:{prepare:stmt,batch:(statements:any[])=>statements.map(s=>s.run())}, MASTER_ENCRYPTION_KEY:'a'.repeat(32) } as unknown as Env;
  return {sql,env};
}

it('迁移、密文、分批查询、截止时间和物理清理', async () => {
  const {sql,env} = database();
  await migrate(env); await migrate(env);
  const meta = {ts:now(),model:'fixture',upstream:'local',status:200,stream:false,applied:false};
  await recordRequest(env, {...meta,ts:retentionStart()}); await recordRequest(env,meta);
  const text = {user:'hello',assistant:'test only',partial:false};
  await recordRequest(env,meta,text);
  expect(sql.prepare('SELECT transcript FROM request_records WHERE id=3').get()?.transcript).not.toContain('hello');
  expect((await readRequest(env,3))?.text).toEqual(text);
  const page = await listRequests(env.DB,999,1); expect(page.next).toBe(3);
  expect(page.items[0]).not.toHaveProperty('transcript');
  expect((await listRequests(env.DB,3,5)).items.map(r=>r.id)).toEqual([2]);
  expect(await readRequest(env,1)).toBeNull();
  for(const [ts,action] of [[retentionStart(),'login_ok'],[now(),'login_fail'],[now(),'chat']] as const) sql.prepare('INSERT INTO audit_log(ts,actor,action) VALUES(?,?,?)').run(ts,'fixture',action);
  expect((await listAudit(env.DB)).map(r=>r.action)).toEqual(['login_fail']);
  await purgeExpired(env.DB);
  expect(sql.prepare('SELECT count(*) AS n FROM request_records').get()?.n).toBe(2);
  expect(sql.prepare('SELECT count(*) AS n FROM audit_log').get()?.n).toBe(2); sql.close();
});

it('密钥采集开关与单次覆盖：真实网关调用路径，模拟上游', async () => {
  const {sql,env}=database(); await migrate(env);
  const admin = (path:string, method:string, data?:any) => {
    const url = new URL('https://local.test/api/'+path);
    return handleAdmin(new Request(url,{method,body:JSON.stringify(data)}),env,url,{});
  };
  const up = await (await admin('upstreams','POST',{name:'test',baseUrl:'https://example.com',apiKey:'fixture',overlayEnabled:false})).json() as any;
  const key = await (await admin('keys','POST',{name:'test',upstreamIds:[up.item.id]})).json() as any;
  expect(key.key.captureContent).toBe(false);
  vi.stubGlobal('fetch',async () => new Response(JSON.stringify({ choices:[{message:{content:'test reply'}}]})));
  try {
    for(const [index,pref] of [null,'1',null,'0'].entries()) {
      if(index === 2) expect((await admin('keys/'+key.key.id,'PUT',{captureContent:true})).status).toBe(200);
      const pending:Promise<any>[]=[];
      const headers = new Headers({ authorization:'Bearer '+key.plaintext }); if(pref) headers.set('x-record-content',pref);
      const req = new Request('https://local.test/v1/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'local input'}]})});
      const resp = await gateway.fetch(req,env,{waitUntil:(p:Promise<any>)=>pending.push(p)} as any);
      expect(resp.status).toBe(200); await resp.text(); await Promise.all(pending);
      const row = await readRequest(env,index+1);
      if(index===1 || index===2) expect(row?.text).toEqual({user:'local input',assistant:'test reply',partial:false});
      else expect(row?.text).toBeNull();
    }
    const stats = await (await admin('stats','GET')).json() as any; expect(stats.recentRequests).toBe(4); expect(stats.latest.applied).toBe(0);
    expect((await listAudit(env.DB)).some(e=>e.action==='chat')).toBe(false);
    expect((await gateway.fetch(new Request('https://local.test/api/requests/2'),env,{} as any)).status).toBe(401);
    expect((await admin('requests/2','GET')).headers.get('cache-control')).toContain('no-store');
    expect(sql.prepare('SELECT token_hash FROM api_keys').get()?.token_hash).toBe(await sha256Hex(key.plaintext));
  } finally { vi.unstubAllGlobals(); sql.close(); }
});
