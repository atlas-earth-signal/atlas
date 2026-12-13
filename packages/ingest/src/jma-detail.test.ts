import {describe, test} from 'node:test';

import {expect} from 'expect';
import {
  applyJmaDetail,
  parseJmaCoordinate,
  parseJmaDetail,
} from './jma-detail.ts';
import {jmaXmlAdapter, parseWolfx} from './adapters.ts';
import {kawabouAdapter} from './adapters-env.ts';

const VOLCANO_XML = `<Report><Head><Title>降灰予報（定時）</Title>
<Headline><Text>現在、桜島は噴火警戒レベル３（入山規制）です。桜島で噴火が発生した場合には、火口から北方向に降灰が予想されます。</Text></Headline></Head>
<Body><VolcanoInfo><Item><Kind><Name>降灰予報（定時）</Name></Kind>
<Areas><Area><Name>桜島</Name><Coordinate>+3134.80+13039.60+1117/</Coordinate></Area></Areas></Item>
</VolcanoInfo></Body></Report>`;

const WARNING_XML = `<Report><Head><Title>気象特別警報・警報・注意報</Title>
<Headline><Text>石川県では、高波に注意してください。</Text></Headline></Head>
<Body><Warning><Item><Kind><Name>波浪警報</Name><Status>継続</Status></Kind>
<Areas><Area><Name>加賀</Name></Area><Area><Name>能登</Name></Area></Areas></Item>
<Item><Kind><Name>雷注意報</Name></Kind>
<Areas><Area><Name>石川県</Name></Area></Areas></Item></Warning></Body></Report>`;

const FORECAST_XML = `<Report><Head><Title>府県天気予報（Ｒ１）</Title></Head>
<Body><MeteorologicalInfos><MeteorologicalInfo><Item>
<Kind><Name>今夜</Name></Kind><Areas><Area><Name>中部</Name></Area></Areas>
<Weather>晴れ</Weather><Temperature>10</Temperature></Item>
<Item><Kind><Name>明日</Name></Kind><Weather>くもり後雨</Weather>
<Temperature>16</Temperature></Item></MeteorologicalInfo></MeteorologicalInfos></Body></Report>`;

describe('jma detail XML', () => {
  test('volcano: level, name, coordinate structured', () => {
    const d = parseJmaDetail(VOLCANO_XML);
    expect(d.volcanoLevel).toBe(3);
    expect(d.volcanoLevelLabel).toBe('入山規制');
    expect(d.latitude).toBeCloseTo(31.58, 2);
    expect(d.longitude).toBeCloseTo(130.66, 2);
    const e = applyJmaDetail(
      {
        sourceId: 'jma-xml',
        kind: 'volcano',
        title: '降灰予報（定時） 桜島',
        region: '桜島',
        body: null,
      },
      d,
    );
    expect(e.metadata?.level).toBe(3);
    expect(e.latitude).toBeCloseTo(31.58, 2);
    expect(e.body).toContain('降灰が予想されます');
  });

  test('warning: phenomena and areas, time-range kinds excluded', () => {
    const d = parseJmaDetail(WARNING_XML);
    expect(d.phenomena).toEqual(['波浪警報', '雷注意報']);
    expect(d.areas).toEqual(['加賀', '能登', '石川県']);
    const e = applyJmaDetail(
      {
        sourceId: 'jma-xml',
        kind: 'warning',
        title: '石川県気象警報・注意報',
        region: '石川県',
        body: '石川県では、高波に注意してください。',
      },
      d,
    );
    expect(e.body).toContain('発表中：波浪警報・雷注意報');
    expect(e.metadata?.phenomena).toEqual(['波浪警報', '雷注意報']);
  });

  test('forecast: weather sequence and temperature range', () => {
    const d = parseJmaDetail(FORECAST_XML);
    expect(d.phenomena).toEqual([]);
    expect(d.weather).toEqual(['晴れ', 'くもり後雨']);
    expect(d.tempMin).toBe(10);
    expect(d.tempMax).toBe(16);
    const e = applyJmaDetail(
      {
        sourceId: 'jma-xml',
        kind: 'forecast',
        title: '静岡県府県天気予報',
        region: '静岡県',
        body: null,
      },
      d,
    );
    expect(e.body).toContain('天気：晴れ → くもり後雨');
    expect(e.body).toContain('気温は10度から16度です');
  });

  test('outlook: possibility ranks, and explicit none', () => {
    const xml =
      '<Report><Body><Item><Kind><Property>' +
      '<Type>雨の警報級の可能性</Type><PossibilityRankOfWarningPart>' +
      '<jmx_eb:PossibilityRankOfWarning refID="1" type="雨の警報級の可能性" condition="[中]"/>' +
      '<jmx_eb:PossibilityRankOfWarning refID="2" type="雪の警報級の可能性" condition="値なし"/>' +
      '</PossibilityRankOfWarningPart></Property></Kind></Item></Body></Report>';
    expect(parseJmaDetail(xml).phenomena).toEqual(['雨の警報級の可能性[中]']);
    const none = applyJmaDetail(
      {
        sourceId: 'jma-xml',
        kind: 'outlook',
        title: '兵庫県早期注意情報',
        region: '兵庫県',
        body: null,
      },
      parseJmaDetail('<Report><Body/></Report>'),
    );
    expect(none.body).toContain('警報級の可能性は発表されていません');
  });

  test('coordinate parser rejects garbage', () => {
    expect(parseJmaCoordinate('north')).toBeNull();
    expect(parseJmaCoordinate(null)).toBeNull();
    expect(parseJmaCoordinate('+3047.58+13018.32+704/')?.latitude).toBeCloseTo(
      30.793,
      3,
    );
  });

  test('feed parse merges detail summaries and cleans volcano headline', () => {
    const url =
      'https://www.data.jma.go.jp/developer/xml/data/20261212080000_0_VFVO53_010000.xml';
    const raw =
      '<!-- atlas-feed:eqvol -->\n<feed><entry>' +
      `<title>降灰予報（定時）</title><id>${url}</id>` +
      '<updated>2026-12-12T08:00:00Z</updated>' +
      '<author><name>気象庁</name></author>' +
      '<content>【火山名　桜島　降灰予報（定時）】現在、桜島は噴火警戒レベル３（入山規制）です。</content>' +
      `</entry></feed>\n<!-- atlas-jma-detail:${url} -->\n` +
      JSON.stringify(parseJmaDetail(VOLCANO_XML));
    const [e] = jmaXmlAdapter.parse(raw);
    expect(e?.title).toBe('降灰予報（定時） 桜島');
    expect(e?.region).toBe('桜島');
    expect(e?.metadata?.level).toBe(3);
    expect(e?.latitude).toBeCloseTo(31.58, 2);
  });
});

describe('wolfx eew structure', () => {
  test('coordinates, body facts and warn areas are kept', () => {
    const [e] = parseWolfx(
      JSON.stringify({
        Title: '緊急地震速報（警報）',
        EventID: '1',
        Hypocenter: '宮城県沖',
        Latitude: 38.2,
        Longitude: 142.7,
        Magunitude: 6.1,
        Depth: 40,
        MaxIntensity: '5強',
        OriginTime: '2026/12/12 10:00:00',
        WarnArea: [{Chiiki: '宮城県'}],
        isFinal: false,
      }),
      'wolfx-http',
    );
    expect(e?.latitude).toBe(38.2);
    expect(e?.longitude).toBe(142.7);
    expect(e?.body).toContain('予想最大震度は5強です');
    expect(e?.body).toContain('警報の対象地域は宮城県です。');
    expect(e?.metadata?.warnAreas).toEqual(['宮城県']);
  });
});

describe('kawabou region', () => {
  test('prefecture from the index becomes the readable region', () => {
    const raw = JSON.stringify({
      crnt_obs_time: '2026/12/12 17:20',
      systems: [
        {
          rsys_cd: 83028000,
          prefecture: '東京都',
          tm: {
            rvrInfo: [
              {
                rvrCd: 83028001,
                tmList: {
                  tmStg: [
                    {
                      obsFcd: '0281700400246',
                      obsTime: '2026/12/12 17:10',
                      stg: 2.16,
                      stgCcd: 0,
                      stgOvlvl: 10,
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    });
    const [e] = kawabouAdapter.parse(raw);
    expect(e?.region).toBe('東京都');
    expect(e?.title).toContain('東京都');
    expect(e?.body).toContain('東京都の河川観測所');
    expect(e?.metadata?.stationCd).toBe('0281700400246');
  });
});
