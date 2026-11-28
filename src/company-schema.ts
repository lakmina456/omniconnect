import { z } from 'zod';
export const workspaceDetailsSchema = z.object({
  workspaceId: z.string().regex(/^[\w-]{1,128}$/),
  name: z.string().trim().min(2).max(80),
  supportEmail: z.union([z.email(),z.literal('')]),
  website: z.union([z.url().refine(value => /^https?:\/\//i.test(value),'Use an HTTP or HTTPS website.'),z.literal('')]),
  description: z.string().trim().max(1000),
});
