/**
 * SAPRead type=CHANGED_AT: the last change of an object, one GET of its ADT object document, no source.
 * The undici mock + AdtClient + createClient live in ./setup-undici-mock.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseClassMetadata } from '../../../src/adt/xml-parser.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { mockResponse } from '../../helpers/mock-fetch.js';
import { createClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const { parseObjectChangeInfo } = await import('../../../src/adt/object-change.js');

describe('SAPRead type=CHANGED_AT', () => {
  it('reads CHANGED_AT for a class: one GET of the object document, no source', async () => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(
      mockResponse(
        200,
        `<?xml version="1.0" encoding="utf-8"?><class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZCL_ARC1_TEST" adtcore:type="CLAS/OC" adtcore:changedAt="2026-12-19T10:15:00Z" adtcore:changedBy="DEVELOPER" adtcore:version="active"/>`,
      ),
    );
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'ZCL_ARC1_TEST',
      objectType: 'CLAS',
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      name: 'ZCL_ARC1_TEST',
      type: 'CLAS/OC',
      changedAt: '2026-12-19T10:15:00Z',
      changedBy: 'DEVELOPER',
      version: 'active',
      objectType: 'CLAS',
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const calledUrl = String(mockFetch.mock.calls[0]?.[0] ?? '');
    expect(calledUrl).toContain('/sap/bc/adt/oo/classes/ZCL_ARC1_TEST');
    expect(calledUrl).not.toContain('/source/');
  });

  it('reads CHANGED_AT for a DDIC table from its blueSource document', async () => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(
      mockResponse(
        200,
        `<?xml version="1.0" encoding="utf-8"?><blue:blueSource xmlns:blue="http://www.sap.com/wbobj/blue" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZTAB" adtcore:type="TABL/DT" adtcore:changedAt="2026-12-18T08:00:00Z" adtcore:changedBy="DEVELOPER" adtcore:version="active"/>`,
      ),
    );
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'ZTAB',
      objectType: 'TABL',
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text).changedAt).toBe('2026-12-18T08:00:00Z');
    expect(String(mockFetch.mock.calls[0]?.[0] ?? '')).toContain('/sap/bc/adt/ddic/tables/ZTAB');
  });

  it('refuses CHANGED_AT for a type it does not cover (FUNC needs its group)', async () => {
    mockFetch.mockReset();
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'Z_FM',
      objectType: 'FUNC',
    });
    expect(result.isError).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('parses the root element whatever its name, after the XML declaration', () => {
    expect(
      parseObjectChangeInfo(
        '<?xml version="1.0" encoding="utf-8"?><program:abapProgram xmlns:program="http://www.sap.com/adt/programs/programs" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZREP" adtcore:type="PROG/P" adtcore:changedAt="2026-12-17T07:00:00Z"/>',
      ),
    ).toEqual({ name: 'ZREP', type: 'PROG/P', changedAt: '2026-12-17T07:00:00Z', changedBy: '', version: '' });
  });

  it('gives the latest changedAt of a class and its parts: a change of a local part alone moves the date', () => {
    expect(
      parseObjectChangeInfo(
        '<?xml version="1.0" encoding="utf-8"?><class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZCL_X" adtcore:type="CLAS/OC" adtcore:changedAt="2026-12-19T10:15:00Z" adtcore:version="active">' +
          '<class:include adtcore:name="CLAS/OC" adtcore:type="CLAS/I" adtcore:changedAt="2026-12-19T10:15:00Z" class:includeType="main"/>' +
          '<class:include adtcore:name="CLAS/OC" adtcore:type="CLAS/I" adtcore:changedAt="2026-12-20T09:30:00Z" class:includeType="implementations"/>' +
          '<class:include adtcore:name="CLAS/OC" adtcore:type="CLAS/I" class:includeType="macros"/>' +
          '</class:abapClass>',
      ).changedAt,
    ).toBe('2026-12-20T09:30:00Z');
  });

  it('V2-S1 (SEGUITO): a class with a part saved and not activated is not given as active', () => {
    // the date of the inactive part is the latest date, while the version stays "active": Nova WOLF saves a print
    // that may equal the one read after the activation, if SAP keeps the date of the save (B19, not proved live)
    const info = parseObjectChangeInfo(
      '<?xml version="1.0" encoding="utf-8"?><class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZCL_MARIO" adtcore:type="CLAS/OC" adtcore:changedAt="2026-12-19T10:15:00Z" adtcore:version="active">' +
        '<class:include adtcore:name="CLAS/OC" adtcore:type="CLAS/I" adtcore:changedAt="2026-12-19T10:15:00Z" adtcore:version="active" class:includeType="main"/>' +
        '<class:include adtcore:name="CLAS/OC" adtcore:type="CLAS/I" adtcore:changedAt="2026-12-20T09:30:00Z" adtcore:version="inactive" class:includeType="implementations"/>' +
        '</class:abapClass>',
    );
    expect(info.changedAt).toBe('2026-12-20T09:30:00Z');
    expect(info.version).toBe('inactive');
  });

  it('V2-S5 (SEGUITO): SAP_DENY_ACTIONS SAPRead.<type> stops CHANGED_AT for that type, not for the others', async () => {
    mockFetch.mockReset();
    const client = createClient();
    const denied = client.withSafety({ ...client.safety, denyActions: ['SAPRead.INCL'] });
    const result = await handleToolCall(denied, DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'ZREP_F01',
      objectType: 'INCL',
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('SAP_DENY_ACTIONS');
    expect(mockFetch).not.toHaveBeenCalled();
    mockFetch.mockResolvedValueOnce(
      mockResponse(
        200,
        `<?xml version="1.0" encoding="utf-8"?><program:abapProgram xmlns:program="http://www.sap.com/adt/programs/programs" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZREP" adtcore:type="PROG/P" adtcore:changedAt="2026-12-17T07:00:00Z" adtcore:version="active"/>`,
      ),
    );
    const other = await handleToolCall(denied, DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'ZREP',
      objectType: 'PROG',
    });
    expect(other.isError).toBeUndefined();
  });

  for (const status of [401, 403, 500]) {
    it(`V2-S6 (SEGUITO): an answer ${status} of SAP is an error, not a "not found"`, async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValue(mockResponse(status, 'error'));
      const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
        type: 'CHANGED_AT',
        name: 'ZCL_ARC1_TEST',
        objectType: 'CLAS',
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).not.toContain('was not found');
      mockFetch.mockReset();
    });
  }

  it('reads CHANGED_AT for a structure: the table URL answers 404, the structure URL once', async () => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(mockResponse(404, 'not found'));
    mockFetch.mockResolvedValueOnce(
      mockResponse(
        200,
        `<?xml version="1.0" encoding="utf-8"?><blue:blueSource xmlns:blue="http://www.sap.com/wbobj/blue" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZSTRUCT" adtcore:type="TABL/DS" adtcore:changedAt="2026-12-18T08:00:00Z" adtcore:version="active"/>`,
      ),
    );
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'ZSTRUCT',
      objectType: 'TABL',
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text).changedAt).toBe('2026-12-18T08:00:00Z');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(String(mockFetch.mock.calls[1]?.[0] ?? '')).toContain('/sap/bc/adt/ddic/structures/ZSTRUCT');
  });

  it('a name that is neither a table nor a structure: not found, after the two URLs', async () => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(mockResponse(404, 'not found'));
    const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
      type: 'CHANGED_AT',
      name: 'ZNONE',
      objectType: 'TABL',
    });
    expect(result.isError).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    mockFetch.mockReset();
  });

  describe('abapLanguageVersion: the value of SAP as it is, absent when SAP does not send it', () => {
    const fixture = (path: string) => readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');
    const probed = (system: string, file: string): string =>
      JSON.parse(fixture(`probe/${system}/responses/GET__sap_bc_adt_${file}.json`)).body;
    const root = (attributes: string) =>
      `<?xml version="1.0" encoding="utf-8"?><intf:abapInterface xmlns:intf="http://www.sap.com/adt/oo/interfaces" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZIF_X" adtcore:type="INTF/OI"${attributes}/>`;

    it.each(['s4hana-2023-onprem-abap-trial', 'abap-platform-2025-onprem-trial'])(
      'recorded documents of %s: CLAS, FUGR, DTEL and DOMA carry it',
      (system) => {
        for (const file of [
          'oo_classes_CL_ABAP_TYPEDESCR',
          'functions_groups_SUNI',
          'ddic_dataelements_MANDT',
          'ddic_domains_MANDT',
        ])
          expect(parseObjectChangeInfo(probed(system, file)).abapLanguageVersion, file).toBe('standard');
      },
    );

    it('recorded documents without it (7.50, and an old include): the field is absent, never "standard"', () => {
      for (const file of ['oo_classes_CL_ABAP_TYPEDESCR', 'functions_groups_SUNI', 'ddic_dataelements_MANDT'])
        expect(parseObjectChangeInfo(probed('npl-750-sp02-dev-edition', file)), file).not.toHaveProperty(
          'abapLanguageVersion',
        );
      for (const file of ['prog-metadata-npl.xml', 'incl-metadata-a4h.xml'])
        expect(parseObjectChangeInfo(fixture(`extensions/source/${file}`)), file).not.toHaveProperty(
          'abapLanguageVersion',
        );
    });

    it('SAPRead CHANGED_AT gives it to the caller', async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, root(' adtcore:version="active" adtcore:abapLanguageVersion="cloudDevelopment"')),
      );
      const result = await handleToolCall(createClient(), DEFAULT_CONFIG, 'SAPRead', {
        type: 'CHANGED_AT',
        name: 'ZIF_X',
        objectType: 'INTF',
      });
      expect(JSON.parse(result.content[0]!.text).abapLanguageVersion).toBe('cloudDevelopment');
    });

    it('a value this server does not know, or an empty one, goes through unchanged', () => {
      expect(parseObjectChangeInfo(root(' adtcore:abapLanguageVersion="5"')).abapLanguageVersion).toBe('5');
      expect(parseObjectChangeInfo(root(' adtcore:abapLanguageVersion=""')).abapLanguageVersion).toBe('');
    });

    it('another prefix for the same namespace reads the same', () => {
      const xml = root(' adtcore:abapLanguageVersion="keyUser"').replaceAll('adtcore', 'ns0');
      expect(parseObjectChangeInfo(xml)).toMatchObject({ name: 'ZIF_X', abapLanguageVersion: 'keyUser' });
    });

    it('the version of a class part does not stand in for the one of the class', () => {
      const xml =
        '<class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="ZCL_X">' +
        '<class:include class:includeType="main" adtcore:abapLanguageVersion="cloudDevelopment"/></class:abapClass>';
      expect(parseObjectChangeInfo(xml)).not.toHaveProperty('abapLanguageVersion');
    });

    it('gives the same value as the class metadata read', () => {
      const xml = fixture('xml/class-metadata.xml');
      for (const document of [
        xml,
        xml.replace('abapLanguageVersion="standard"', 'abapLanguageVersion="cloudDevelopment"'),
        xml.replace('abapLanguageVersion="standard"', 'abapLanguageVersion=""'),
        xml.replace('adtcore:abapLanguageVersion="standard"', ''),
      ])
        expect(parseObjectChangeInfo(document).abapLanguageVersion).toBe(
          parseClassMetadata(document).abapLanguageVersion,
        );
    });
  });
});
