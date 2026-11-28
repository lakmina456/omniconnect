import type {User as SupabaseUser} from '@supabase/supabase-js';
import {supabase} from './supabase';
export type User={uid:string;email?:string;displayName:string};
export const appUser=(u:SupabaseUser):User=>({uid:u.id,email:u.email,displayName:u.user_metadata.full_name||u.email?.split('@')[0]||'Team member'});
export async function signIn(email:string,password:string,register=false){if(!supabase)throw new Error('Supabase is not configured.');const result=register?await supabase.auth.signUp({email,password}):await supabase.auth.signInWithPassword({email,password});if(result.error)throw result.error;return result.data.session;}
export async function googleSignIn(){if(!supabase)return;const {error}=await supabase.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.origin+location.pathname}});if(error)throw error;}
export async function facebookSignIn(){if(!supabase)return;const {error}=await supabase.auth.signInWithOAuth({provider:'facebook',options:{redirectTo:location.origin+location.pathname,scopes:'email,public_profile'}});if(error)throw error;}
export async function resetPassword(email:string){if(!supabase)return;const {error}=await supabase.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname+'?recovery=1'});if(error)throw error;}
export async function signOut(){const result=await supabase?.auth.signOut();if(result?.error)throw result.error;}
