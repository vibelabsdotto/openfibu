import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types';
import { writeAudit } from '../common/audit';
import { DatabaseService } from '../database/database.service';
import { hostedSignUpEnabled } from '../users/hosted-sign-up';

export interface UpdateStatus {
  current: string;
  latest: { version: string; url: string; published_at: string } | null;
  update_available: boolean;
  checked_at: string | null;
  update: {
    from: string;
    to: string;
    state: 'running' | 'done' | 'rolled_back' | 'failed';
    step?: 'download' | 'backup' | 'install' | 'restore';
    reason?: string;
    backup?: string;
    started_at: string;
    finished_at?: string;
  } | null;
}
export type UpdatesAnswer =
  | {
      available: false;
      /** Null when the image was built without a release. */
      current: string | null;
      /** How this installation gets a new version; null on a server with many
       * companies, where that is the operator's business. */
      guide: Platform | null;
    }
  | ({ available: true; guide: Platform } & UpdateStatus);

type Platform = 'coolify' | 'terminal';
const platform = (): Platform =>
  process.env.OPENFIBU_PLATFORM === 'coolify' ? 'coolify' : 'terminal';

/** Forwards an owner's wish to the updater, see deploy/selfhost/updater.mjs.
 * The API itself never gets access to Docker, and the updater installs nothing
 * but the latest release. */
@Injectable()
export class UpdatesService {
  constructor(private readonly database: DatabaseService) {}

  status(): Promise<UpdatesAnswer> {
    return this.ask('GET', '/');
  }

  check(auth: AuthContext): Promise<UpdatesAnswer> {
    this.person(auth);
    return this.ask('POST', '/check');
  }

  async start(auth: AuthContext, version: string): Promise<UpdatesAnswer> {
    this.person(auth);
    const answer = await this.ask('POST', '/update', { version });
    if (!answer.available)
      throw new ConflictException({ error: 'updates_unavailable' });
    await writeAudit(this.database.db, {
      actor: auth.email,
      action: 'installation.update_started',
      entity: 'installation',
      before: { version: answer.current },
      after: { version },
    });
    return answer;
  }

  /** The guard has already checked that this is an owner. */
  private person(auth: AuthContext): void {
    if (auth.via !== 'session')
      throw new ForbiddenException({ error: 'session_required' });
  }

  private unavailable(): UpdatesAnswer {
    return {
      available: false,
      current: process.env.OPENFIBU_VERSION || null,
      guide: hostedSignUpEnabled() ? null : platform(),
    };
  }

  private async ask(
    method: string,
    path: string,
    body?: object,
  ): Promise<UpdatesAnswer> {
    const origin = process.env.UPDATER_URL;
    // On a server with many companies no single owner may restart it.
    if (!origin || hostedSignUpEnabled()) return this.unavailable();
    let response: Response;
    try {
      response = await fetch(new URL(path, origin), {
        method,
        ...(body && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      // Switched off with OPENFIBU_UPDATER=0, or just being replaced.
      return this.unavailable();
    }
    const answer = (await response.json()) as UpdateStatus & {
      available?: false;
      error?: string;
    };
    if (!response.ok)
      throw new ConflictException({ error: answer.error ?? 'updater_failed' });
    // It runs, but reaches neither Docker nor the files of this installation.
    if (answer.available === false) return this.unavailable();
    return { available: true, guide: platform(), ...answer };
  }
}
