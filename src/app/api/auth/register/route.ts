import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { hashPassword, signToken, setAuthCookie } from '@/lib/auth';
import { safeErrorMessage, logError } from '@/lib/errors';
import { rateLimitAuth } from '@/lib/rate-limit';

// Max password length to prevent DoS via huge bcrypt inputs.
const MAX_PASSWORD_LENGTH = 1024;
const MAX_NAME_LENGTH = 100;

export async function POST(request: NextRequest) {
  try {
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Cuerpo de la petición inválido' },
        { status: 400 }
      );
    }
    const { name, email, password } = body;

    // Rate limit: 5 registros / 15 min por IP (mitigación de spam).
    const rl = rateLimit(
      `register:${clientIpFrom(request.headers)}`,
      5,
      15 * 60_000
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { success: false, error: `Demasiados registros desde esta IP. Reintentá en ${rl.retryAfterSec} segundos.` },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
      );
    }

    if (
      !email ||
      typeof email !== 'string' ||
      !password ||
      typeof password !== 'string'
    ) {
      return NextResponse.json(
        { success: false, error: 'Email y contraseña son obligatorios' },
        { status: 400 }
      );
    }

    // Rate limit: 5 registrations per 15 minutes per (IP, email).
    // Prevents automated account farming from a single IP, and caps
    // repeated attempts to register the same email.
    const rl = rateLimitAuth(request, 'register', email);
    if (!rl.allowed) {
      return NextResponse.json(
        { success: false, error: `Demasiados registros. Reintenta en ${rl.retryAfterSec}s.` },
        {
          status: 429,
          headers: {
            'Retry-After': String(rl.retryAfterSec),
            'X-RateLimit-Limit': String(rl.limit),
            'X-RateLimit-Remaining': '0',
          },
        }
      );
    }

    if (password.length < 6) {
      return NextResponse.json(
        { success: false, error: 'La contraseña debe tener al menos 6 caracteres' },
        { status: 400 }
      );
    }

    if (password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json(
        { success: false, error: 'La contraseña excede la longitud máxima permitida' },
        { status: 400 }
      );
    }

    if (name && (typeof name !== 'string' || name.length > MAX_NAME_LENGTH)) {
      return NextResponse.json(
        { success: false, error: 'Nombre inválido' },
        { status: 400 }
      );
    }

    // Email format + length validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email) || email.length > 254) {
      return NextResponse.json(
        { success: false, error: 'Email inválido' },
        { status: 400 }
      );
    }

    const existingUser = await db.user.findUnique({
      where: { email: email.toLowerCase() },
    });

    if (existingUser) {
      return NextResponse.json(
        { success: false, error: 'Ya existe una cuenta con este email' },
        { status: 400 }
      );
    }

    const hashedPassword = await hashPassword(password);

    const user = await db.user.create({
      data: {
        email: email.toLowerCase(),
        name: name || null,
        password: hashedPassword,
      },
    });

    const token = signToken({ userId: user.id, email: user.email });
    const response = NextResponse.json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });
    setAuthCookie(response, token);

    return response;
  } catch (error) {
    logError('Register', error);
    return NextResponse.json(
      { success: false, error: safeErrorMessage(error, 'Error interno del servidor') },
      { status: 500 }
    );
  }
}
