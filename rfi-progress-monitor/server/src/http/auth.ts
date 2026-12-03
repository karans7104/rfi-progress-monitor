import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { AppError } from '../errors.js';
import type { AuthUser } from '../services/common.js';

const secret = new TextEncoder().encode(config.jwtSecret);

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function login(db: Db, username: string, pw: string) {
  const { rows } = await db.query(`SELECT * FROM users WHERE username = $1 AND active = true`, [username]);
  const u = rows[0];
  // Compare against a dummy hash when the user does not exist, so timing does not reveal valid usernames.
  const ok = await bcrypt.compare(pw, u?.pw_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
  if (!u || !ok) throw new AppError(401, 'BAD_LOGIN', 'Wrong username or password.');
  const jwt = await new SignJWT({ role: u.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(u.id))
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(secret);
  return { jwt, user: publicUser(u) };
}

export function publicUser(u: any): AuthUser {
  return { id: u.id, username: u.username, name: u.name, role: u.role, company: u.company };
}

/** Verifies the bearer JWT and loads the (still active) user on every request. */
export function authenticate(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization ?? '';
      const raw = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!raw) throw new AppError(401, 'NO_AUTH', 'Please log in.');
      let sub: string | undefined;
      try {
        ({ payload: { sub } } = await jwtVerify(raw, secret));
      } catch {
        throw new AppError(401, 'BAD_AUTH', 'Your session has expired. Please log in again.');
      }
      const { rows } = await db.query(`SELECT * FROM users WHERE id = $1 AND active = true`, [Number(sub)]);
      if (!rows[0]) throw new AppError(401, 'BAD_AUTH', 'Your account is not active.');
      req.user = publicUser(rows[0]);
      next();
    } catch (e) {
      next(e);
    }
  };
}
