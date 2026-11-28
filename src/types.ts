export type Platform = 'whatsapp'|'facebook'|'instagram'|'tiktok'|'youtube';
export type Role = 'admin'|'marketing'|'agent'|'analyst';
export interface Conversation { id:string; audienceCount?:number|null; audienceSource?:string; accountId:string; accountName:string; platform:Platform; kind:'message'|'comment'; author:string; preview:string; status:'open'|'pending'|'resolved'|'archived'; assignedTo:string|null; priority:boolean; unreadCount:number; answered:boolean; createdAt:number; lastActivityAt:number; lastInboundAt:number; originalUrl?:string; context?:{title:string;videoId?:string;likeCount?:number;history?:string;thumbnail?:string;publishedAt?:string;replyCount?:number}; firstResponseAt?:number; resolvedAt?:number; uncertainReply?:boolean;repliesComplete?:boolean;repliesLoadedAt?:number }
export interface Message {id:string;content:string;author:string;direction:'inbound'|'outbound';sentAt:number;deliveryStatus?:string;attachments?:{url?:string;path?:string;type:string;name?:string;blocked?:boolean}[]}
export interface Account {id:string;platform:Platform;name:string;externalId:string;status:string;isSandbox?:boolean;lastSyncAt?:number;error?:string;lastSyncError?:string;syncedCount?:number;capabilities:{comments:boolean;messages:boolean;reply:boolean}}
export interface Template {id:string;title:string;content:string;category:string}
export interface Member {id:string;name:string;email:string;role:Role}
export interface Notice {id:string;title:string;platform:Platform;conversationId?:string;read:boolean;createdAt:number}
export const platforms:Platform[]=['whatsapp','facebook','instagram','tiktok','youtube'];
export const labels:Record<Platform,string>={whatsapp:'WhatsApp',facebook:'Facebook',instagram:'Instagram',tiktok:'TikTok',youtube:'YouTube'};
