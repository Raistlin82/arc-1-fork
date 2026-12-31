/** What a service binding update must give back: the body replaces every service and version of the binding. */
import { escapeXmlAttr } from './xml-parser.js';

export interface ServiceBindingService {
  name: string;
  versions: Array<{ version: string; serviceDefinition: string }>;
}

type Node = Record<string, unknown>;

const node = (value: unknown): Node =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Node) : {};
const list = (value: unknown): Node[] =>
  value === undefined || value === '' ? [] : (Array.isArray(value) ? value : [value]).map(node);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * Services and versions for the update body, with the caller's change applied to one version. Refuses whatever
 * ARC-1 cannot read, or cannot carry in its body, instead of dropping it.
 *
 * The binding implementation is not checked: SAP keeps it although the body sends it empty (live on BTP 919).
 */
export function serviceBindingServices(
  name: string,
  root: Node,
  provided: { version?: unknown; serviceDefinition?: unknown; odataVersion?: unknown; category?: unknown },
): ServiceBindingService[] {
  const refuse = (why: string): never => {
    throw new Error(`Cannot update SRVB ${name}: ${why} Nothing was written. Change this binding in ADT.`);
  };
  const binding = node(root.binding);
  const type = text(binding['@_type']);
  if (type !== 'ODATA') refuse(`its binding type is ${type || 'unknown'}, and ARC-1 writes only ODATA.`);
  if (provided.odataVersion === undefined && !/^V[24]$/.test(text(binding['@_version']))) {
    refuse('SAP did not return a known OData version, and the update would reset it.');
  }
  if (provided.category === undefined && !/^[01]$/.test(text(binding['@_category']))) {
    refuse('SAP did not return a known binding category, and the update would reset it.');
  }

  const services = list(root.services).map((service) => ({
    name: text(service['@_name']),
    versions: list(service.content).map((content) => {
      for (const part of ['minorVersion', 'patchVersion', 'buildVersion']) {
        const value = text(content[`@_${part}`]);
        if (value !== '' && value !== '0') refuse(`a service version has ${part} ${value}, which ARC-1 cannot write.`);
      }
      const data = node(content.bindingTypeData).content;
      if (text(data) || text(node(data)['#text']))
        refuse('a service version has binding data, which ARC-1 cannot write.');
      return {
        version: text(content['@_version']),
        serviceDefinition: text(node(content.serviceDefinition)['@_name']),
      };
    }),
  }));
  const all = services.flatMap((service) => service.versions);
  if (all.length === 0 || services.some((service) => !service.name || service.versions.length === 0)) {
    refuse('SAP did not return its services, and the update would reset them.');
  }
  if (all.some((entry) => !entry.version || !entry.serviceDefinition)) {
    refuse('SAP did not return the version or the service definition of a service, and the update would reset it.');
  }

  const version = text(provided.version);
  const serviceDefinition = text(provided.serviceDefinition);
  const matches = version ? all.filter((entry) => entry.version === version) : all;
  const known = all.map((entry) => entry.version).join(', ');
  // A new number would replace the stored version, not add one.
  if (matches.length === 0)
    refuse(`it has service version ${known}, not ${version}. ARC-1 does not add or rename versions.`);
  if (serviceDefinition) {
    if (matches.length > 1) {
      refuse(
        services.length > 1
          ? 'it has more than one service, and the change does not say which.'
          : `it has service versions ${known}: name one with "version".`,
      );
    }
    matches[0]!.serviceDefinition = serviceDefinition;
  }
  return services;
}

export function servicesXml(services: readonly ServiceBindingService[]): string {
  return services
    .map((service) => {
      const versions = service.versions.map(
        (entry) => `    <srvb:content srvb:version="${escapeXmlAttr(entry.version)}">
      <srvb:serviceDefinition adtcore:name="${escapeXmlAttr(entry.serviceDefinition)}"/>
    </srvb:content>`,
      );
      return `  <srvb:services srvb:name="${escapeXmlAttr(service.name)}">\n${versions.join('\n')}\n  </srvb:services>`;
    })
    .join('\n');
}
