import type {Conversation,Message,Account,Template,Member,Notice} from './types';
const now=Date.now();
export const demoConversations:Conversation[]=[
 ['maya','Maya Fernando','instagram','message','Hi! Is the new linen collection available in sage green?',3,1],
 ['liam','Liam Carter','youtube','comment','Such a helpful guide! Could you share the dimensions of the desk?',12,1],
 ['amara','Amara Silva','whatsapp','message','Thank you! Could you help me track my order #1042?',24,1],
 ['daniel','Daniel Lee','facebook','comment','Love this setup. Do you deliver outside Colombo?',46,0],
 ['sara','Sara Wilson','instagram','message','The package arrived today and everything looks beautiful!',85,0],
 ['nimal','Nimal Perera','whatsapp','message','Perfect, that answers my question. Thanks for your help!',130,0],
 ['olivia','Olivia Chen','youtube','comment','Would love to see more behind-the-scenes videos like this.',210,0],
 ['ethan','Ethan Brooks','facebook','message','Are you open this weekend? I would like to visit the showroom.',320,0],
].map(([id,author,platform,kind,preview,minutes,unread],i)=>({id:String(id),author:String(author),platform:platform as Conversation['platform'],kind:kind as Conversation['kind'],preview:String(preview),accountId:String(platform),accountName:'Demo Company',status:i===5?'resolved':i===3?'pending':'open',assignedTo:i===2?'demo':null,priority:i===0||i===2,unreadCount:Number(unread),answered:i===5,createdAt:now-Number(minutes)*60000,lastActivityAt:now-Number(minutes)*60000,lastInboundAt:now-Number(minutes)*60000,...(kind==='comment'?{context:{title:i===1?'A thoughtful workspace, made simple':'Small details. A better everyday.',history:'Synthetic preview content'}}:{})}));
export const demoMessages:Record<string,Message[]>=Object.fromEntries(demoConversations.map(c=>[c.id,[{id:c.id+'-1',content:c.preview,author:c.author,direction:'inbound',sentAt:c.lastActivityAt,deliveryStatus:'received'}]]));
export const demoAccounts:Account[]=['whatsapp','facebook','instagram','youtube'].map(p=>({id:p,platform:p as Account['platform'],name:'Demo Company',externalId:'synthetic',status:'demo',capabilities:{comments:p!=='whatsapp',messages:p!=='youtube',reply:false}}));
export const demoTemplates:Template[]=[{id:'welcome',title:'A warm welcome',content:'Hi {{customer}}! Thank you for reaching out. How can we help you today?',category:'General'},{id:'shipping',title:'Delivery information',content:'We would be happy to check delivery options. Please share your city and the product you are interested in.',category:'Shipping'},{id:'thanks',title:'Thank you',content:'Thank you for your kind words! We are so glad you love it.',category:'General'}];
export const demoMembers:Member[]=[{id:'demo',name:'Alex Morgan',email:'alex@example.test',role:'admin'},{id:'sam',name:'Sam Rivera',email:'sam@example.test',role:'agent'}];
export const demoNotices:Notice[]=demoConversations.filter(c=>c.unreadCount).map(c=>({id:c.id,title:`New ${c.kind} from ${c.author}`,platform:c.platform,conversationId:c.id,read:false,createdAt:c.lastActivityAt}));

// Synthetic counts exercise audience priority in the explicitly labeled preview.
demoConversations.forEach((c,index)=>{if(index<5){c.audienceCount=[12500,3200,0,180,900][index];c.audienceSource="Synthetic demo";}});
