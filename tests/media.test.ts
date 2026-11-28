import {describe,it,expect} from 'vitest';
import {validateMedia,MAX_MEDIA_BYTES} from '../supabase/functions/_shared/media';
import {sortAudience} from '../src/inbox';
import type {Conversation} from '../src/types';
describe('media policy',()=>{
 it('rejects oversized files before any upload',()=>expect(validateMedia({size:MAX_MEDIA_BYTES+1,type:'video/mp4'},'facebook','message')).toContain('30 MB'));
 it('respects smaller WhatsApp media limits',()=>expect(validateMedia({size:6*1024*1024,type:'image/jpeg'},'whatsapp','message')).toContain('5 MB'));
 it('rejects unsupported content and comment attachments',()=>{expect(validateMedia({size:100,type:'text/html'},'facebook','message')).toBeTruthy();expect(validateMedia({size:100,type:'image/png'},'youtube','comment')).toContain('text');});
 it('permits small supported media',()=>expect(validateMedia({size:1024,type:'audio/ogg'},'whatsapp','message')).toBe(''));
 it('does not pretend browser WebM works on WhatsApp',()=>expect(validateMedia({size:1024,type:'audio/webm'},'whatsapp','message')).toContain('does not accept'));
 it('rejects invalid sizes',()=>expect(validateMedia({size:NaN,type:'image/png'},'facebook','message')).toBeTruthy());
});
it('sorts known audience sizes above unknown, including true zero',()=>{const data=[{id:'unknown',lastActivityAt:9},{id:'zero',audienceCount:0,lastActivityAt:1},{id:'large',audienceCount:1000,lastActivityAt:2}] as Conversation[];expect(sortAudience(data,'audience').map(x=>x.id)).toEqual(['large','zero','unknown']);expect(data[0].id).toBe('unknown');});
