export const MAX_MEDIA_BYTES=30*1024*1024;
export function validateMedia(file:{size:number;type:string},platform:string,kind:string){
 if(!Number.isFinite(file.size)||file.size<=0||typeof file.type!=='string')return 'Invalid attachment';
 if(file.size>MAX_MEDIA_BYTES)return 'You cannot upload messages over 30 MB. Compress the file, split the video, or send a secure sharing link instead.';
 if(kind==='comment')return 'Comments support text and emojis; use a sharing link for media.';
 if(!/^(image\/(jpeg|png)|video\/mp4|audio\/(mpeg|mp4|ogg|aac|webm))$/.test(file.type))return 'Unsupported media format';
 if(platform==='whatsapp'&&file.type==='audio/webm')return 'WhatsApp does not accept WebM audio. Attach an OGG/Opus, MP3 or M4A recording instead.';
 const cap=platform==='whatsapp'?(file.type.startsWith('image/')?5:16):platform==='instagram'&&file.type.startsWith('image/')?8:25;
 if(file.size>cap*1024*1024)return `This platform allows at most ${cap} MB for this media. Compress it or send a secure sharing link.`;
 return '';
}
