import {expect,it} from 'vitest';
import {workspaceDetailsSchema} from '../src/company-schema';
const details={workspaceId:'workspace-1',name:'Demo Company',supportEmail:'help@example.test',website:'https://example.test',description:'Test company'};
it('accepts user-entered company information and optional blank contacts',()=>{expect(workspaceDetailsSchema.parse(details).name).toBe('Demo Company');expect(workspaceDetailsSchema.parse({...details,supportEmail:'',website:''}).website).toBe('');});
it('rejects non-web website URLs and invalid contact details',()=>{expect(()=>workspaceDetailsSchema.parse({...details,website:'javascript:alert(1)'})).toThrow();expect(()=>workspaceDetailsSchema.parse({...details,supportEmail:'invalid'})).toThrow();expect(()=>workspaceDetailsSchema.parse({...details,workspaceId:'other/workspace'})).toThrow();});
