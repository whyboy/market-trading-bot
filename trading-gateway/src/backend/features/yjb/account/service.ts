import { createHash, randomUUID } from "node:crypto";
import type { BrokerRequest, BrokerStatus } from "@shared/contracts/broker";
import { reconnectDelay } from "@shared/domain/reconnectPolicy";
import {
  YongjinbaoClient,
  BrokerFailure,
  BrokerSessionExpired,
  BrokerRejection,
  type TradingClient,
} from "../../../providers/yjb";

export type YongjinbaoClientFactory = (
  deviceId: string,
  signal: AbortSignal,
) => Promise<TradingClient>;
const SESSION_IDLE_MS = 60 * 60 * 1000;
type Credentials = Extract<BrokerRequest, { action: "login" }>["credentials"];

/** Single account owner. BrokerService uses this same client; its 103/519 links multiplex requests. */
export class YongjinbaoAccountBackend {
  onStop: () => void = () => {};
  onReady: () => void = () => {};
  private client?: TradingClient;
  // Login, keepalive/recovery and business run concurrently; session stop aborts every operation.
  private readonly operations = new Set<AbortController>();
  private keepAliveTimer?: ReturnType<typeof setTimeout>;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private expiresAt = 0;
  private idleLockEnabled = false;
  private recovery?: {
    account: string;
    password: string;
    deviceId: string;
    serverAccount?: string;
    tradingKey: string;
    canRecoverAuthentication: boolean;
  };
  private state: BrokerStatus = this.empty();
  constructor(private readonly create: YongjinbaoClientFactory = YongjinbaoClient.create) {}
  get currentClient() {
    return this.client;
  }
  get tradingAccountKey() {
    return this.recovery?.tradingKey ?? null;
  }
  get currentState(): Readonly<BrokerStatus> {
    return this.state;
  }
  begin() {
    const controller = new AbortController();
    this.operations.add(controller);
    return controller;
  }
  end(controller: AbortController) {
    this.operations.delete(controller);
  }
  logout() {
    this.stopSession();
    this.state = this.empty();
    return this.status();
  }
  beginLogin(account: string, idleLockEnabled = false) {
    this.idleLockEnabled = idleLockEnabled;
    this.state = {
      ...this.empty(),
      phase: "authenticating",
      sessionId: randomUUID(),
      accountMasked: `****${account.slice(-4)}`,
    };
  }
  async login(
    credentials: Credentials,
    deviceId: string,
    signal: AbortSignal,
    current: () => void,
  ) {
    const client = await this.create(deviceId, signal);
    try {
      current();
    } catch (error) {
      client.close();
      throw error;
    }
    this.attach(client);
    await client.login(credentials.account, credentials.password, signal);
    current();
    this.state = {
      ...this.state,
      phase: "ready",
      clientName: client.accountProfile?.clientName ?? null,
      companyName: client.accountProfile?.companyName ?? null,
    };
    this.recovery = {
      ...credentials,
      deviceId: deviceId,
      serverAccount: client.accountIdentity,
      tradingKey: createHash("sha256")
        .update(JSON.stringify([deviceId, client.accountIdentity ?? credentials.account]))
        .digest("hex"),
      canRecoverAuthentication: true,
    };
    this.activity();
    this.onReady();
    return this.status();
  }
  private empty(): BrokerStatus {
    return {
      broker: "guojin",
      phase: "signedOut",
      sessionId: null,
      accountMasked: null,
      clientName: null,
      companyName: null,
      message: null,
      capabilities: { login: true, funds: true, positions: true, orders: true },
    };
  }

  status(): BrokerStatus {
    if (this.idleExpired()) this.invalidate("交易会话已超过60分钟未操作，请重新登录。");
    else if (this.state.phase === "ready" && !this.client?.open)
      this.handleSessionFailure(new BrokerFailure("券商连接已断开。", false, true));
    return {
      ...this.state,
      capabilities: { ...this.state.capabilities },
    };
  }

  invalidate(message: string, resumeBlocked = true) {
    this.state = {
      ...this.state,
      phase: "disconnected",
      sessionId: null,
      clientName: null,
      companyName: null,
      message,
      resumeBlocked,
    };
    this.stopSession();
  }

  private stopSession() {
    if (this.client) this.client.onClose = undefined;
    this.onStop();
    clearTimeout(this.keepAliveTimer);
    clearTimeout(this.expiryTimer);
    clearTimeout(this.reconnectTimer);
    this.recovery = undefined;
    this.expiresAt = 0;
    const client = this.client;
    this.client = undefined;
    if (client) {
      client.onClose = undefined;
      client.close();
    }
    const operations = [...this.operations];
    this.operations.clear();
    for (const operation of operations) operation.abort();
  }

  private attach(client: TradingClient) {
    this.client = client;
    client.onClose = (error) => {
      if (this.client === client && this.state.phase === "ready") this.handleSessionFailure(error);
    };
  }

  setIdleLock(sessionId: string, enabled: boolean) {
    const status = this.status();
    if (status.sessionId !== sessionId || !["ready", "authenticating"].includes(status.phase))
      throw new BrokerFailure("券商会话已变化，请重新获取登录状态。");
    if (this.idleLockEnabled !== enabled) {
      this.idleLockEnabled = enabled;
      this.expiresAt = enabled ? Date.now() + SESSION_IDLE_MS : 0;
      this.scheduleExpiry();
    }
    return this.status();
  }

  private idleExpired() {
    return this.expiresAt > 0 && Date.now() >= this.expiresAt;
  }

  private scheduleExpiry() {
    clearTimeout(this.expiryTimer);
    if (!this.expiresAt) return;
    this.expiryTimer = setTimeout(
      () => this.invalidate("交易会话已超过60分钟未操作，请重新登录。"),
      Math.max(0, this.expiresAt - Date.now()),
    );
    this.expiryTimer.unref();
  }

  activity() {
    // Only explicit successful business extends the optional idle lock; polling/303 do not.
    this.expiresAt = this.idleLockEnabled ? Date.now() + SESSION_IDLE_MS : 0;
    if (this.recovery) this.recovery.canRecoverAuthentication = true;
    this.scheduleExpiry();
    this.scheduleKeepAlive();
  }

  handleSessionFailure(error: BrokerFailure) {
    const credentials = this.recovery;
    const expiresAt = this.expiresAt;
    const expired = error instanceof BrokerSessionExpired;
    const idleExpired = expiresAt > 0 && Date.now() >= expiresAt;
    this.invalidate(error.message, idleExpired || error instanceof BrokerRejection);
    if (
      (!error.connectionLost && !expired) ||
      !credentials ||
      idleExpired ||
      (expired && !credentials.canRecoverAuthentication)
    )
      return;
    // Only a previously confirmed session can reauthenticate. Initial/failed login never retries.
    this.recovery = credentials;
    this.expiresAt = expiresAt;
    this.state = {
      ...this.state,
      phase: "authenticating",
      sessionId: randomUUID(),
      message: expired ? "券商登录已失效，正在重新登录…" : "券商连接中断，正在重新登录…",
      resumeBlocked: false,
    };
    this.scheduleExpiry();
    this.scheduleReconnect(this.state.sessionId!, reconnectDelay("network"));
  }

  private scheduleReconnect(identity: string, delayMs: number) {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.reconnect(identity), delayMs);
    this.reconnectTimer.unref();
  }

  private async reconnect(identity: string) {
    if (this.state.sessionId !== identity || !this.recovery) return;
    const credentials = this.recovery;
    const controller = this.begin();
    let client: TradingClient | undefined;
    let loginStarted = false;
    let identityMismatch = false;
    const current = () => {
      controller.signal.throwIfAborted();
      if (identity !== this.state.sessionId) throw new BrokerFailure("旧重连已取消。");
      if (this.idleExpired()) throw new BrokerFailure("交易会话已超过60分钟未操作。");
    };
    try {
      client = await this.create(credentials.deviceId, controller.signal);
      current();
      this.attach(client);
      loginStarted = true;
      await client.login(credentials.account, credentials.password, controller.signal);
      current();
      if (credentials.serverAccount && client.accountIdentity !== credentials.serverAccount) {
        identityMismatch = true;
        throw new BrokerFailure("重新登录返回了不同资金账户，请手动核对。");
      }
      // A second expiry before any successful authenticated business must not loop passwords.
      credentials.canRecoverAuthentication = false;
      this.state = {
        ...this.state,
        phase: "ready",
        message: null,
        clientName: client.accountProfile?.clientName ?? null,
        companyName: client.accountProfile?.companyName ?? null,
      };
      this.scheduleKeepAlive();
      this.onReady();
    } catch (error) {
      if (client) {
        client.onClose = undefined;
        client.close();
      }
      if (identity !== this.state.sessionId) return;
      this.client = undefined;
      const retryable =
        !identityMismatch &&
        !this.idleExpired() &&
        !(error instanceof BrokerRejection) &&
        (!loginStarted || (error instanceof BrokerFailure && error.connectionLost));
      if (retryable) {
        this.scheduleReconnect(
          identity,
          reconnectDelay(loginStarted ? "auth-cooldown" : "network"),
        );
      } else {
        const message = error instanceof BrokerFailure ? error.message : "券商重连失败。";
        this.invalidate(
          `${message}请手动重新登录。`,
          identityMismatch ||
            this.idleExpired() ||
            error instanceof BrokerRejection ||
            loginStarted,
        );
      }
    } finally {
      this.end(controller);
    }
  }

  private scheduleKeepAlive(delay = 20 * 60 * 1000) {
    clearTimeout(this.keepAliveTimer);
    this.keepAliveTimer = setTimeout(() => void this.keepAlive(), delay);
    this.keepAliveTimer.unref();
  }

  private async keepAlive() {
    if (this.status().phase !== "ready") return;
    const identity = this.state.sessionId;
    const controller = this.begin();
    try {
      await this.client!.keepAlive(controller.signal);
      if (identity === this.state.sessionId) {
        if (this.recovery) this.recovery.canRecoverAuthentication = true;
        this.scheduleKeepAlive();
      }
    } catch (error) {
      if (identity === this.state.sessionId) {
        if (
          error instanceof BrokerSessionExpired ||
          (error instanceof BrokerFailure && error.connectionLost)
        )
          this.handleSessionFailure(error);
        else this.invalidate("券商会话保活失败，请重新登录。", error instanceof BrokerRejection);
      }
    } finally {
      this.end(controller);
    }
  }
}
