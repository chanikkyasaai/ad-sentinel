import type { StoredAsset } from './db';

/**
 * Sample fleet for "Sentinel Air" (fictional Part 91/135 operator + MRO).
 * Registrations use the N-number format but are illustrative. Models and
 * serials were chosen so the bundled AD corpus exercises every verdict:
 * all-model, serial range in/out, installed P/N, by-reference (EASA/TCCA/ANAC/
 * Boeing RB), customer-code mapping (737-8H4) and component (engine) ADs.
 */
export function sampleFleet(today: string): StoredAsset[] {
  const u = (hoursTotal: number, cyclesTotal: number, hoursPerDay: number, cyclesPerDay: number) => ({ hoursTotal, cyclesTotal, asOf: today, hoursPerDay, cyclesPerDay });
  const ac = (id: string, tail: string, make: string, model: string, serialNumber: string, manufactureDate: string, util: ReturnType<typeof u>, extra: Partial<StoredAsset> = {}): StoredAsset => ({
    id, kind: 'aircraft', tail, make, model, serialNumber, manufactureDate, modifications: [], installedParts: [], utilisation: util, sample: true, ...extra,
  });
  const eng = (id: string, parent: StoredAsset, pos: string, make: string, model: string, serialNumber: string, extra: Partial<StoredAsset> = {}): StoredAsset => ({
    id, kind: 'engine', tail: parent.tail, parentId: parent.id, make, model, serialNumber: serialNumber, modifications: [], installedParts: [],
    // Engines have their own time since new (engines are overhauled/exchanged); same daily rates as the airframe.
    utilisation: parent.utilisation ? { ...parent.utilisation, hoursTotal: Math.round(parent.utilisation.hoursTotal * (pos === '2' ? 0.58 : 0.64)), cyclesTotal: Math.round(parent.utilisation.cyclesTotal * (pos === '2' ? 0.58 : 0.64)) } : undefined,
    manufactureDate: parent.manufactureDate, sample: true, ...extra, partNumber: extra.partNumber,
  });

  const n481 = ac('ADS-N481SA', 'N481SA', 'Piper Aircraft, Inc.', 'PA-28-181', '2843321', '2008-05-14', u(6120, 7400, 1.6, 2.2));
  const n22c = ac('ADS-N22SA', 'N22SA', 'Cirrus Design Corporation', 'SR22T', '1604', '2017-03-02', u(1188, 1350, 1.4, 1.3), {
    installedParts: [{ partNumber: '19181-002', serialNumber: 'UPL-0417', description: 'upper power lever' }],
  });
  const n182 = ac('ADS-N182SA', 'N182SA', 'Textron Aviation Inc.', '182R', '18268311', '1984-09-20', u(9450, 11200, 0.9, 1.1));
  const n600 = ac('ADS-N600SA', 'N600SA', 'Piper Aircraft, Inc.', 'PA-46-600TP', '4698030', '2019-06-11', u(2210, 1980, 1.2, 1.0));
  const n350 = ac('ADS-N350SA', 'N350SA', 'Textron Aviation Inc.', 'B300', 'FL-381', '2004-02-18', u(11870, 10120, 2.1, 1.8));
  const n47p = ac('ADS-N47SA', 'N47SA', 'Pilatus Aircraft Ltd.', 'PC-12/47E', '2104', '2021-08-30', u(3020, 2610, 2.4, 2.0));
  const n408 = ac('ADS-N408SA', 'N408SA', 'Textron Aviation Inc.', '408', '408-0020', '2023-04-03', u(2780, 3150, 4.0, 4.4));
  const n505 = ac('ADS-N505SA', 'N505SA', 'Embraer S.A.', 'EMB-505', '50500212', '2014-10-07', u(5240, 4310, 1.8, 1.4));
  const n72a = ac('ADS-N72SA', 'N72SA', 'ATR-GIE Avions de Transport Régional', 'ATR72-212A', '1186', '2014-11-25', u(24650, 27400, 6.1, 7.2));
  const n130 = ac('ADS-N130SA', 'N130SA', 'Airbus Helicopters', 'EC130T2', '8104', '2015-05-19', u(6890, 13800, 2.6, 5.5));
  const n320 = ac('ADS-N320SA', 'N320SA', 'Airbus SAS', 'A320-214', '5123', '2012-04-27', u(41210, 23950, 9.4, 4.8));
  const n738 = ac('ADS-N738SA', 'N738SA', 'The Boeing Company', '737-8H4', '36612', '2011-09-15', u(38730, 21840, 9.0, 4.6), {
    modifications: [],
  });

  const aircraft = [n481, n22c, n182, n600, n350, n47p, n408, n505, n72a, n130, n320, n738];
  const engines: StoredAsset[] = [
    eng('ADS-N481SA-E1', n481, '1', 'Lycoming Engines', 'O-360-A4M', 'L-38411-36A', { installedParts: [{ partNumber: 'LW-13923', description: 'connecting rod bushing' }, { partNumber: 'LW-12775', description: 'piston pin' }] }),
    eng('ADS-N22SA-E1', n22c, '1', 'Continental Aerospace Technologies, Inc.', 'TSIO-550-K', '1029384'),
    eng('ADS-N182SA-E1', n182, '1', 'Lycoming Engines', 'O-540-J3C5D', 'L-26817-40A', { installedParts: [{ partNumber: 'LW-12775', description: 'piston pin' }, { partNumber: '78030', description: 'connecting rod assembly', manufactureDate: '2012-05-02' }] }),
    eng('ADS-N600SA-E1', n600, '1', 'Pratt & Whitney Canada Corp.', 'PT6A-42A', 'PCE-PJ0841'),
    eng('ADS-N350SA-E1', n350, '1', 'Pratt & Whitney Canada Corp.', 'PT6A-60A', 'PCE-PJ1203'),
    eng('ADS-N350SA-E2', n350, '2', 'Pratt & Whitney Canada Corp.', 'PT6A-60A', 'PCE-PJ1219'),
    eng('ADS-N47SA-E1', n47p, '1', 'Pratt & Whitney Canada Corp.', 'PT6E-67XP', 'PCE-PX0331'),
    eng('ADS-N408SA-E1', n408, '1', 'Pratt & Whitney Canada Corp.', 'PT6A-65SC', 'PCE-PS0118'),
    eng('ADS-N408SA-E2', n408, '2', 'Pratt & Whitney Canada Corp.', 'PT6A-65SC', 'PCE-PS0121'),
    eng('ADS-N505SA-E1', n505, '1', 'Pratt & Whitney Canada Corp.', 'PW535E', 'PCE-DX0410'),
    eng('ADS-N505SA-E2', n505, '2', 'Pratt & Whitney Canada Corp.', 'PW535E', 'PCE-DX0412'),
    eng('ADS-N72SA-E1', n72a, '1', 'Pratt & Whitney Canada Corp.', 'PW127M', 'PCE-ED1871'),
    eng('ADS-N72SA-E2', n72a, '2', 'Pratt & Whitney Canada Corp.', 'PW127M', 'PCE-ED1874'),
    eng('ADS-N130SA-E1', n130, '1', 'Safran Helicopter Engines, S.A.', 'Arriel 2D', '50771'),
    eng('ADS-N320SA-E1', n320, '1', 'CFM International, S.A.', 'CFM56-5B4/3', '577-412'),
    eng('ADS-N320SA-E2', n320, '2', 'CFM International, S.A.', 'CFM56-5B4/3', '577-498'),
    eng('ADS-N738SA-E1', n738, '1', 'CFM International, S.A.', 'CFM56-7B26', '894-221'),
    eng('ADS-N738SA-E2', n738, '2', 'CFM International, S.A.', 'CFM56-7B26', '894-307'),
  ];
  return [...aircraft, ...engines];
}
