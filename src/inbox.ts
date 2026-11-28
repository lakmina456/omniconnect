import type {Conversation} from './types';
export function sortAudience(items:Conversation[],sort:string){return [...items].sort((a,b)=>sort==='audience'?(b.audienceCount??-1)-(a.audienceCount??-1)||b.lastActivityAt-a.lastActivityAt:b.lastActivityAt-a.lastActivityAt);}
export {MAX_MEDIA_BYTES,validateMedia} from '../supabase/functions/_shared/media';
export const OVERSIZE_MESSAGE='You cannot upload messages over 30 MB. Compress the file, split the video, or send a secure sharing link instead.';
