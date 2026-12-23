import type { Lexicon } from './words.js';

export const stationNames: Lexicon = {
  'st:hiyorizaka': ["日和坂駅", "Hiyorizaka Station"],
  'st:ryokogai': ["稜光街駅", "Ryokogai Station"],
  'st:kumominato': ["雲港駅", "Kumominato Station"],
  'st:hiyorizaka-river': ["浮光川水上駅", "Fukogawa Ferry Station"],
  'st:hiyorizaka-shrine': ["日和神社前駅", "Hiyori Shrine Station"],
  'st:kumominato-shiomidai': ["汐見台駅", "Shiomidai Station"],
  'st:shinonome': ["東雲新都心駅", "Shinonome CBD Station"],
  'st:shinonome-north': ["東雲北駅", "North Shinonome Station"],
  'st:sumizomecho': ["墨染町本町駅", "Sumizomecho Honmachi Station"],
  'st:sumizomecho-canal': ["墨染運河桟橋駅", "Sumizome Canal Pier Station"],
  'st:hotaruzawa': ["蛍沢自然公園駅", "Hotaruzawa Nature Park Station"],
  'st:hotaruzawa-gate': ["蛍沢南門・渓谷駅", "Hotaruzawa South Gate, Valley Station"],
  'st:aoiumi': ["碧海湾岸駅", "Aoiumi Bayfront Station"],
  'st:aoiumi-port': ["碧海水上ターミナル", "Aoiumi Ferry Terminal"],
  'st:tsukimi': ["月見庭園島駅", "Tsukimi Garden Island Station"],
  'st:tsukimi-beach': ["月見東浜駅", "East Tsukimi Beach Station"],
  'st:hoshioka': ["星岡学園駅", "Hoshioka Campus Station"],
  'st:kagurazaka': ["鏡花芸術文化駅", "Kagurazaka Arts Station"],
  'st:shirakawa': ["白川生活駅", "Shirakawa Community Station"],
  'st:tenku': ["天穹航空ターミナル駅", "Tenku Aerospace Terminal Station"],
};

export const lineNames: Lexicon = {
  'L1_seikan_loop': ["晴環線", "Seikan Loop"],
  'L2_north_express': ["北環急行線", "North Loop Express"],
  'L3_bayfront_line': ["碧海湾岸線", "Aoiumi Bay Line"],
  'L4_shisei_metro': ["紫星深層地下鉄", "Violet Star Deep Metro"],
  'L5_fukogawa_ferry': ["浮光川水上バス", "Fukogawa Water Bus"],
  'L6_qingkong_express': ["晴空新幹線", "Seikuu Shinkansen"],
  'A1_skyport_ring': ["雲港環状飛行船航路", "Kumominato Airship Loop"],
  'A2_bay_airship': ["湾横断星海飛行船急行", "Star Sea Cross-Bay Airship Express"],
  'S1_shinonome_shuttle': ["東雲緊急シャトル", "Shinonome Emergency Shuttle"],
};

export const stampMotifs: Lexicon = {
  'stamp:xmas-2026': ['雪の舞う駅前に、星を頂く杉の木と小さな屋台。', 'Snow falls on a star-topped cedar and a stall outside the station.'],
};

export const stampTitles: Lexicon = {
  'stamp:xmas-2026': ['日和坂クリスマスマーケット・星あかりのツリー', 'Hiyorizaka Christmas Market · Starlit Tree'],
  'stamp:hiyorizaka': ["日和坂駅 · 浮光川鉄橋と夕焼け", "Hiyorizaka Station · Fukogawa bridge at sunset"],
  'stamp:ryokogai': ["稜光街駅 · 木彫りのフクロウと読書灯", "Ryokogai Station · Wooden owl and reading lamp"],
  'stamp:kumominato': ["雲港駅 · 南口の跨線テラスと時計塔", "Kumominato Station · South terrace and clock tower"],
  'stamp:shinonome': ["東雲新都心駅 · 光翼ツインタワー", "Shinonome CBD Station · Wings of Light Towers"],
  'stamp:sumizomecho': ["墨染町駅 · 運河と古書", "Sumizomecho Station · Canal and rare books"],
  'stamp:hotaruzawa': ["蛍沢駅 · 山林の蛍", "Hotaruzawa Station · Forest fireflies"],
  'stamp:aoiumi': ["碧海湾岸駅 · 晴空の輪", "Aoiumi Bayfront Station · Seikuu Wheel"],
  'stamp:tsukimi': ["月見庭園島駅 · 白金灯台", "Tsukimi Garden Island Station · Platinum Lighthouse"],
  'stamp:kagurazaka': ["鏡花駅 · 幕間の舞台", "Kagurazaka Station · Stage at intermission"],
};

export const sourceTitles: Lexicon = {
  'prototype-network': ["晴空都鉄道幹線網（北環急行線・晴環線）", "Seikuu City rail network (North Loop Express and Seikan Loop)"],
  'sim-fares': ["模擬運賃（晴空都鉄道の営業キロ別）", "Simulated fares by rail distance"],
  'sim-times': ["模擬所要時間", "Simulated journey times"],
  'sim-hours': ["模擬運行時間帯", "Simulated service hours"],
  'prototype-spaces': ["都市の公共空間のモデル", "Public space models"],
  'fictional': ["架空の店舗", "Fictional shops"],
  'open-meteo': ["Open-Meteoの気象データ", "Open-Meteo weather data"],
  'expansion-contract': ["晴空都12地区拡張計画の骨組み（AD-6）", "Seikuu City’s 12-district expansion plan (AD-6)"],
  'qingkong-weather': ["晴空都独自の気象モデル", "Seikuu City weather model"],
};

export const sourceNotes: Lexicon = {
  'prototype-network': ["日和坂・稜光街・雲港の直通網は大都市の鉄道網を参考に駅の接続だけを再現しています。外部の時刻表とは連動しません。", "Direct links between Hiyorizaka, Ryokogai and Kumominato model the connections of a metropolitan railway. They use no live timetables."],
  'sim-fares': ["営業距離の端数を切り上げ、4～6 kmは200晴空クレジット、11～15 kmは260晴空クレジットです。日和坂～稜光街5.5 kmと稜光街～雲港4.8 kmは200、日和坂～雲港10.3 kmは11 km扱いで260です。IC・乗り換え割引や変動料金はなく、simulatedと表示します。", "Distances round up to whole kilometers. Hiyorizaka–Ryokogai (5.5 km) and Ryokogai–Kumominato (4.8 km) cost 200 Seikuu Credits in the 4–6 km band. Hiyorizaka–Kumominato (10.3 km) rounds to 11 km, or 260 in the 11–15 km band. No smartcard fares, transfer discounts or surge pricing apply. Fares are marked simulated."],
  'sim-times': ["日中の走行時間に数分の待ち時間を加え、徒歩時間は推定しています。実際の時刻表ではなくsimulatedと表示します。", "Daytime travel estimates include a few minutes of waiting and approximate walking times. Times are marked simulated."],
  'sim-hours': ["晴空都時間（JST）05:00～翌00:20の固定ダイヤです。各区間の乗車予定時刻（board_at_ms）で判定します。04:56に歩き始め05:00に乗車できる場合は通行可、00:19出発で00:23乗車なら出発前に止めます。期限付きのODPT時刻表は使わず、simulatedと表示します。", "Service runs from 05:00 to 00:20 Seikuu City time (JST). Each leg uses its scheduled boarding time (board_at_ms). Walking at 04:56 to board at 05:00 works. Leaving at 00:19 to board at 00:23 is blocked up front. The fixed schedule is marked simulated and uses no time-limited ODPT feeds."],
  'prototype-spaces': ["日和坂駅東口広場、浮光川の河岸、南稜光公園、雲港南口テラス歩道などをモデルにしています。出来事や交流は架空のものです。", "Public spaces include Hiyorizaka East Plaza, Fukogawa Riverbank, South Ryoko Park and Kumominato South Terrace. All events and encounters are fictional."],
  'fictional': ["店名、商品、価格、営業時間は架空で、実在の店舗とは関係ありません。", "Names, goods, prices and opening hours are fictional and unrelated to real businesses."],
  'open-meteo': ["現在と毎時の天気は地区ごとの実測値ではなく、Open-Meteoの予報です。30分ごとに各地区の代表地点を一括取得し、全市で共有します。取得できない間は前回の値を使い、3時間を超えると模擬天気と明記して切り替えます。", "Current and hourly conditions come from Open-Meteo forecasts for representative points in each district. The city shares one update every 30 minutes. If an update fails, the previous snapshot stays in use for up to three hours before switching to labeled simulated weather."],
  'expansion-contract': ["地区、駅、計画中の交通区間のみを登録しています。滞在できる地点は含みません。", "Lists districts, stations and planned links only. It includes no places where residents can stay."],
  'qingkong-weather': ["独自の決定論的な気象エンジンが地区の微気候と季節ごとの日較差から現在と毎時の天気を計算します。全地区と連携先が同じ観測データを参照します。", "A deterministic model uses local microclimates and seasonal temperature swings to generate current and hourly weather. All districts and integrations share one snapshot."],
};

export const sourceLicenses: Lexicon = {
  'open-meteo': [
    'データはCC BY 4.0。無料のホスト型APIは非商用で1日10,000回未満の利用に限られます。定期購読や広告のあるサービスには有料APIが必要です。',
    'Data under CC BY 4.0. The free hosted API is for noncommercial use below 10,000 calls per day. Services with subscriptions or ads must use the paid API.',
  ],
};
