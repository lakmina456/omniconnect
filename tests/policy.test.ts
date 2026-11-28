import {describe,it,expect,vi,afterEach} from 'vitest';
import {createHmac} from 'node:crypto';
import {canReply,replyWindow,verifySignature} from '../supabase/functions/_shared/security';
import {provider} from '../supabase/functions/_shared/provider';
afterEach(()=>vi.unstubAllGlobals());
describe('workspace authorization',()=>{
 it('restricts agents to assigned conversations',()=>{expect(canReply('agent','u1','u2')).toBe(false);expect(canReply('agent','u1','u1')).toBe(true);expect(canReply('agent','u1',null)).toBe(false);});
 it('rejects analysts and invalid roles',()=>{expect(canReply('analyst','u1',null)).toBe(false);expect(canReply('owner','u1',null)).toBe(false);});
 it('allows managers',()=>expect(canReply('marketing','u1','u2')).toBe(true));
});
it('verifies the exact webhook body and rejects malformed signatures',async()=>{const raw='{"id":1}',secret='test-only',sig='sha256='+createHmac('sha256',secret).update(raw).digest('hex');expect(await verifySignature(raw,sig,secret)).toBe(true);expect(await verifySignature('{"id":2}',sig,secret)).toBe(false);expect(await verifySignature(raw,'sha256=abc',secret)).toBe(false);});
it('enforces the exact messaging window boundary and rejects future timestamps',()=>{expect(replyWindow(1000,86401000)).toBe(false);expect(replyWindow(1000,86400999)).toBe(true);expect(replyWindow(0)).toBe(false);expect(replyWindow(2000,1000)).toBe(false);});
describe('provider failures',()=>{
 it('surfaces expired authorization',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{}',{status:401})));await expect(provider('https://example.test','token')).rejects.toThrow('expired');});
 it('surfaces quota errors',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:{errors:[{reason:'quotaExceeded'}]}}),{status:403})));await expect(provider('https://example.test','token')).rejects.toThrow('quota');});
 it('treats POST timeouts as ambiguous',async()=>{vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('timeout')));await expect(provider('https://example.test','token',{method:'POST'})).rejects.toMatchObject({ambiguous:true});});
 it('does not mark a rejected permission request as delivered',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{}',{status:403})));await expect(provider('https://example.test','token',{method:'POST'})).rejects.toMatchObject({ambiguous:false});});
 it('treats server failures during sends as ambiguous',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{}',{status:503})));await expect(provider('https://example.test','token',{method:'POST'})).rejects.toMatchObject({ambiguous:true});});
});
