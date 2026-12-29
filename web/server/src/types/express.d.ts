import type { Request } from 'express';
import type { SessionAdmin, SessionUser } from './lib/auth';

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
      admin?: SessionAdmin;
    }
  }
}

export type AuthedRequest = Request & { user: SessionUser };
export type AdminRequest = Request & { admin: SessionAdmin };

export {};
