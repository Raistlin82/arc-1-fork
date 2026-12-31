/** Full XML replacements must merge the current metadata under the SAP lock. */
import type { AdtClient } from '../../adt/client.js';
import { lockObject, unlockObject, updateObject } from '../../adt/crud.js';
import { requireDataElementFields } from '../../adt/data-element-fields.js';
import {
  formatKtdWriteReport,
  type KtdShortText,
  type KtdWriteReport,
  type MessageClassMessage,
  normalizeAdtLanguage,
  rewriteKtdDocument,
} from '../../adt/ddic-xml.js';
import { requireDomainFields } from '../../adt/domain-attributes.js';
import { checkOperation, OperationType } from '../../adt/safety.js';
import { serviceBindingServices } from '../../adt/service-binding-update.js';
import {
  hasStoredEnvelope,
  OriginalLanguageError,
  readStoredRoot,
  requireFixedValueTexts,
  requireStoredEnvelope,
  requireTextLanguage,
} from '../../adt/stored-envelope.js';
import { logger } from '../../server/logger.js';
import { getCachedFeatures } from '../feature-cache.js';
import { type ToolResult, textResult } from '../shared.js';
import {
  buildCreateXml,
  getMetadataWriteProperties,
  mergeMetadataWriteProperties,
  resolveWriteSystemType,
  vendorContentTypeForType,
} from '../write-helpers.js';
import type { SapWriteContext } from './context.js';
import { verifySavedMessages } from './message-class.js';

function keptTexts(count: unknown): string {
  if (typeof count !== 'number' || count === 0) return '';
  return ` Kept the stored text of ${count} fixed value${count === 1 ? '' : 's'}.`;
}

export async function writeMetadataUpdate(ctx: SapWriteContext, existingPackage?: string): Promise<ToolResult> {
  const { client, args, config, type, name, objectUrl, transport, invalidateWrittenObject } = ctx;
  const language = args.language as string | undefined;
  // Routes to several systems do not admit the argument (multi-target-write-surface.ts).
  const canDeclare = !client.safety.multiTargetWrite && !config.targetId;
  const dryRun = type === 'SKTD' && args.dryRun === true;
  const prepare = async (current: AdtClient, originalLanguage?: string) => {
    if (type === 'SKTD') {
      // Omit version: the editable envelope includes pending node changes. An
      // explicit active read would revert them on the next update (2026-09-02).
      const { source: envelope } = await current.getKtd(name);
      const report: KtdWriteReport = { proseHeadings: [] };
      const body = rewriteKtdDocument(
        envelope,
        ctx.hasSource ? ctx.source : undefined,
        args.shortTexts as KtdShortText[] | undefined,
        report,
      );
      const summary = formatKtdWriteReport(envelope, body, report, dryRun);
      return {
        body,
        result: textResult(
          `${dryRun ? `Dry run for ${type} ${name} — nothing was written.` : `Successfully updated ${type} ${name}.`}\n${summary}`,
        ),
      };
    }
    const cloud = resolveWriteSystemType(config, current) === 'btp';
    if (cloud && language && type === 'MSAG') throw new Error('MSAG language requires a single on-premise target.');
    const merged = await mergeMetadataWriteProperties(current, type, name, getMetadataWriteProperties(args), cloud);
    if (hasStoredEnvelope(type)) {
      const root = await readStoredRoot(current.http, current.safety, type, objectUrl);
      if (type === 'DOMA') requireDomainFields(name, root, getMetadataWriteProperties(args));
      if (type === 'DTEL') requireDataElementFields(name, root, getMetadataWriteProperties(args));
      if (type === 'SRVB') merged._services = serviceBindingServices(name, root, getMetadataWriteProperties(args));
      const stored = requireStoredEnvelope(type, name, root, {
        cloud,
        // Nothing but SAP's answer proves that it accepted another language for this session.
        language: originalLanguage ? undefined : normalizeAdtLanguage(config.language),
      });
      requireTextLanguage(type, name, stored.masterLanguage, args, { sameAsSession: true, canDeclare });
      if (originalLanguage && type === 'DOMA') {
        requireFixedValueTexts(name, originalLanguage, merged._withoutText as string[], canDeclare);
      }
      merged._stored = stored;
    }
    const body = buildCreateXml(
      type,
      name,
      String(existingPackage ?? args.package ?? merged._package ?? '$TMP'), // the verified package wins
      String(args.description ?? merged._description ?? name),
      merged,
      config.language,
      config.username || (await current.getEffectiveUser()),
      cloud,
    );
    const messages = type === 'MSAG' ? (merged.messages as MessageClassMessage[]) : [];
    const preserved = language
      ? messages
      : messages.filter((m) => m.selfExplanatory === false || m.documented === true);
    return {
      body,
      preserved,
      masterLanguage: merged._masterLanguage as string | undefined,
      result: textResult(
        `Successfully updated ${type} ${name}.${originalLanguage ? ` Texts are in its original language ${originalLanguage}.` : ''}${keptTexts(merged._keptTexts)}`,
      ),
    };
  };

  // A preview validates the same transformation without reserving a snapshot.
  if (dryRun) return (await prepare(client)).result;
  checkOperation(client.safety, OperationType.Update, 'MetadataUpdate');
  const update = async (current: AdtClient, originalLanguage?: string) => {
    const lock = await lockObject(current.http, current.safety, objectUrl, 'MODIFY', getCachedFeatures()?.abapRelease);
    let writeAttempted = false;
    try {
      const { body, preserved = [], result, masterLanguage } = await prepare(current, originalLanguage);
      writeAttempted = true;
      await updateObject(
        current.http,
        current.safety,
        objectUrl,
        body,
        lock.lockHandle,
        vendorContentTypeForType(type),
        transport ?? (lock.corrNr || undefined),
      );
      const deleted = (args.deleteMessages as string[] | undefined) ?? [];
      if (deleted.length || preserved.length)
        await verifySavedMessages(current, name, deleted, preserved, language, masterLanguage);
      if (deleted.length)
        return textResult(`Successfully updated MSAG ${name}. Deleted messages: ${deleted.join(', ')}.`);
      return result;
    } finally {
      try {
        await unlockObject(current.http, objectUrl, lock.lockHandle);
      } finally {
        if (writeAttempted) {
          try {
            invalidateWrittenObject(type, name);
          } catch {
            logger.warn('Metadata cache invalidation failed after a write attempt.');
          }
        }
      }
    }
  };
  try {
    return await client.withStatefulSession((current) => update(current));
  } catch (error) {
    if (!(error instanceof OriginalLanguageError)) throw error;
    // Nothing was written and the lock is free: do it all again as ADT does, in the language of the object.
    const { originalLanguage } = error;
    requireTextLanguage(type, name, originalLanguage, args, { sameAsSession: false, canDeclare });
    return client.withStatefulSession((current) => update(current, originalLanguage), originalLanguage);
  }
}
