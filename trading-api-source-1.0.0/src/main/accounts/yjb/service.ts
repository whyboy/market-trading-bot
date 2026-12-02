import { accountHistory } from "@shared/domain/accountHistory";
import { brokerLoginSchema, brokerStatusSchema, type BrokerStatus } from "@shared/contracts/broker";
import type {
  BrokerAccountLogin,
  BrokerAccountStatus,
  BrokerPreferences,
} from "@shared/contracts/broker-account";
import { BackendFailure, type BackendClient } from "../../backend/client";
import { emptyBrokerAccount, type BrokerAccountStorage } from "./storage";

// One independent brokerage account; switching replaces its connection and all pending reads.
export class BrokerAccountService {
  private record = emptyBrokerAccount();
  private loaded?: Promise<void>;
  private started?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  private active?: AbortController;
  private revision = 0;
  private message: string | null = null;
  constructor(
    private backend: Pick<BackendClient, "call">,
    private storage: BrokerAccountStorage,
  ) {}
  private load() {
    return (this.loaded ??= this.storage
      .read()
      .then((record) => {
        this.record = record;
      })
      .catch((error: unknown) => {
        this.message = error instanceof Error ? error.message : "无法读取券商账户。";
      }));
  }
  initialize() {
    return (this.started ??= this.load().then(async () => {
      const { account, password, keepSignedIn, resumeAllowed } = this.record;
      if (!keepSignedIn || !resumeAllowed || !password) return;
      try {
        await this.login({ account, password });
      } catch {
        /* Status presents failure; never replay authentication. */
      }
    }));
  }
  private save() {
    const snapshot = { ...this.record };
    const write = this.writes.catch(() => {}).then(() => this.storage.save(snapshot));
    this.writes = write;
    return write;
  }
  private async backendStatus(): Promise<BrokerStatus> {
    return brokerStatusSchema.parse(
      await this.backend.call({ operation: "broker", request: { action: "status" } }),
    );
  }
  async status(): Promise<BrokerAccountStatus> {
    await this.load();
    const revision = this.revision;
    const status = await this.backendStatus();
    if (revision !== this.revision) return this.status();
    if (
      !this.active &&
      status.phase === "disconnected" &&
      status.resumeBlocked &&
      this.record.resumeAllowed
    ) {
      this.record = { ...this.record, resumeAllowed: false };
      await this.save();
      if (revision !== this.revision) return this.status();
    }
    if (
      !this.active &&
      (status.phase === "signedOut" || status.phase === "disconnected") &&
      !this.record.rememberPassword &&
      !this.record.keepSignedIn
    )
      this.record.password = null;
    return {
      ...status,
      message: this.message ?? status.message,
      account: this.record.account,
      knownAccounts: accountHistory(this.record.knownAccounts, this.record.account),
      rememberPassword: this.record.rememberPassword,
      keepSignedIn: this.record.keepSignedIn,
      idleLockEnabled: this.record.idleLockEnabled,
      hasSavedPassword: this.record.rememberPassword && !!this.record.password,
      savedPasswordLength:
        this.record.rememberPassword && this.record.password ? this.record.password.length : 0,
      revision: this.revision,
      busy: !!this.active,
    };
  }
  async login(input: BrokerAccountLogin, signal?: AbortSignal) {
    await this.load();
    if (this.active) throw new Error("券商正在处理账户操作，请稍后再试。");
    const password =
      input.password ||
      (this.record.rememberPassword && input.account === this.record.account
        ? this.record.password
        : null);
    const parsed = brokerLoginSchema.safeParse({ account: input.account, password });
    if (!parsed.success) throw new Error("请输入资金账号和交易密码。");
    const controller = new AbortController();
    this.active = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const revision = ++this.revision;
    const preserveResume =
      this.record.keepSignedIn &&
      this.record.resumeAllowed &&
      this.record.account === input.account &&
      this.record.password === password;
    const current = () => {
      combined.throwIfAborted();
      if (revision !== this.revision) throw new Error("券商账户已切换。");
    };
    this.message = null;
    try {
      current();
      // Keep previously confirmed credentials across an interrupted restore; new credentials
      // become eligible for automatic login only after a successful response.
      this.record = {
        ...this.record,
        knownAccounts: accountHistory(this.record.knownAccounts, this.record.account),
        account: input.account,
        password:
          preserveResume || (this.record.account === input.account && this.record.rememberPassword)
            ? this.record.password
            : null,
        resumeAllowed: preserveResume,
      };
      await this.save();
      current();
      await this.backend.call({ operation: "broker", request: { action: "logout" } });
      current();
      const result = brokerStatusSchema.parse(
        await this.backend.call(
          {
            operation: "broker",
            request: {
              action: "login",
              credentials: parsed.data,
              idleLockEnabled: this.record.idleLockEnabled,
            },
            deviceId: this.storage.deviceId(),
          },
          combined,
        ),
      );
      current();
      if (result.phase !== "ready") throw new Error("券商登录未完成，请手动重试。");
      // Kept in main memory for preference changes; storage drops it unless explicitly requested.
      this.record = {
        ...this.record,
        knownAccounts: accountHistory(this.record.knownAccounts, input.account),
        password,
        resumeAllowed: this.record.keepSignedIn,
      };
      await this.save();
      current();
      return { ...(await this.status()), busy: false };
    } catch (error) {
      if (revision === this.revision) {
        this.record = {
          ...this.record,
          resumeAllowed:
            preserveResume && !(error instanceof BackendFailure && error.authenticationRejected),
        };
        this.message = error instanceof Error ? error.message : "券商登录未完成，请手动重试。";
        await this.backend
          .call({ operation: "broker", request: { action: "logout" } })
          .catch(() => {});
        if (revision === this.revision) await this.save().catch(() => {});
      }
      throw error;
    } finally {
      parsed.data.password = "";
      input.password = "";
      if (this.active === controller) this.active = undefined;
    }
  }
  async preferences(value: BrokerPreferences) {
    await this.load();
    if (this.active) throw new Error("券商正在处理账户操作，请稍后再试。");
    const controller = new AbortController();
    this.active = controller;
    const revision = this.revision;
    const previous = this.record;
    let saved = false;
    let configuredSession: string | undefined;
    const current = () => {
      controller.signal.throwIfAborted();
      if (revision !== this.revision) throw new Error("券商账户已切换。");
    };
    try {
      const status = await this.backendStatus();
      current();
      this.record = {
        ...this.record,
        ...value,
        resumeAllowed:
          value.keepSignedIn &&
          !status.resumeBlocked &&
          (status.phase === "ready" || this.record.resumeAllowed) &&
          !!this.record.password,
      };
      await this.save();
      saved = true;
      current();
      if (
        value.idleLockEnabled !== previous.idleLockEnabled &&
        status.sessionId &&
        (status.phase === "ready" || status.phase === "authenticating")
      ) {
        configuredSession = status.sessionId;
        await this.backend.call(
          {
            operation: "broker-idle-lock",
            sessionId: status.sessionId,
            enabled: value.idleLockEnabled,
          },
          controller.signal,
        );
        current();
      }
    } catch (error) {
      if (revision === this.revision) {
        this.record = previous;
        // Compensate only the exact session; never apply an old preference to a new login.
        const rollback = [];
        if (saved) rollback.push(this.save());
        if (configuredSession)
          rollback.push(
            this.backend.call({
              operation: "broker-idle-lock",
              sessionId: configuredSession,
              enabled: previous.idleLockEnabled,
            }),
          );
        const results = await Promise.allSettled(rollback);
        if (results.some((result) => result.status === "rejected"))
          throw new Error("锁定设置同步或恢复失败，请重新读取账户状态并重新设置。", {
            cause: error,
          });
      }
      throw error;
    } finally {
      if (this.active === controller) this.active = undefined;
    }
    current();
    return this.status();
  }
  async logout() {
    await this.load();
    ++this.revision;
    this.active?.abort();
    const controller = new AbortController();
    this.active = controller;
    this.message = null;
    this.record = {
      ...this.record,
      keepSignedIn: false,
      resumeAllowed: false,
      password: this.record.rememberPassword ? this.record.password : null,
    };
    try {
      // Stop the session even if disk persistence fails; a failure is still reported to the user.
      const stopped = this.backend.call({ operation: "broker", request: { action: "logout" } });
      await Promise.all([stopped, this.save()]);
      return { ...(await this.status()), busy: false };
    } finally {
      if (this.active === controller) this.active = undefined;
    }
  }
  async revealPassword(account: string) {
    await this.load();
    if (!this.record.rememberPassword || this.record.account !== account || !this.record.password)
      throw new Error("此资金账号没有已记住的密码。");
    return this.record.password;
  }
}
