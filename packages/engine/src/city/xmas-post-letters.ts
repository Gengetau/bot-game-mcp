/** Each envelope belongs to an existing neighbour. The two decisions are independent:
 * how to carry the letter and what to do with the reply. Keep all three readings together. */
import type { Lang } from './i18n/words.js';

export type Line = readonly [zh: string, ja: string, en: string];
export const read = (line: Line, lang: Lang) => line[lang === 'zh' ? 0 : lang === 'ja' ? 1 : 2];
type Option = [label: Line, consequence: Line, memory: Line];
export interface Letter {
  npc: string;
  name: readonly [ja: string, en: string];
  envelope: Line;
  start: Line;
  carry: [Option, Option];
  door: Line;
  station: Line;
  opened: Line;
  reply: [Option, Option];
  end: Line;
}

export const letters: Record<string, Letter> = {
  page: {
    npc: 'npc:shiorido-keeper', name: ['栞堂の店主', 'Shiorido bookseller'],
    envelope: ['牛皮纸上贴了两枚方向相反的邮票。','逆さ合わせの切手が二枚、クラフト紙の上に。','Two stamps face opposite ways on brown paper.'],
    start: ['信封窄得像一条书脊。邮筒旁的铅笔字说，清理退回来的旧书，抖出一封已经贴好邮票的信。卡在护封里，竟跟着那本书坐了三年冷板凳。封口露出一小截红线。','背表紙ほどの細い封筒。返ってきた古本をはたいたら、切手まで貼った手紙が落ちたそうだ。カバーの中で本と一緒に三年も売れ残っていた。封の端に赤い糸が少し出ている。','A note by the box says this spine-thin letter fell out of a used book. Stamped and ready, it sat unsold inside the dust jacket for three years. A bit of red thread sticks out.'],
    carry: [
      [['把线绕在指上','指に糸を巻く','Wind it round a finger'],['线头打了结，刚好抵住指甲。像有人在另一头轻轻牵了一下。','結び目が爪に当たる。向こうで誰かが引いたみたいだ。','A knot catches your nail like a tiny tug from the other end.'],['指尖的小结','指先の結び目','A knot at your fingertip']],
      [['夹进路线图','路線図に挟む','Tuck it in a map'],['路线图折起来，红线从站名下垂出来，替这座城标好了读到哪儿。','畳むと駅名から糸が垂れた。街の読みかけのところだ。','The thread hangs under a station name, marking your place in the city.'],['给地图夹的书签','路線図のしおり','A bookmark for a map']],
    ],
    door: ['店主腾出窗边一小块桌面，连橡皮屑也掸干净了。','店主は窓辺の机を空け、消しゴムのかすまで払った。','The bookseller brushes even the eraser crumbs off a table by the window.'],
    station: ['店主拎着空书篮赶到站厅，把篮子倒扣在膝上当书桌。','駅に来た店主は空の本かごを膝に伏せて机にした。','At the station the bookseller upends an empty book basket for a desk.'],
    opened: ['“是从前来躲午休的小姑娘。”里面只有一张更正表。第七十二页，鲸鱼换气的间隔，印错了一个零。小姑娘如今在海上做记录，随信附了三排歪歪扭扭的秒数。“我当年说，等你亲眼看见了，回来告诉我。她还真数了。”','「昼休みに逃げ込んできた子だ」。正誤表が一枚。七十二ページ、鯨の息継ぎの間隔にゼロが一つ多い。今は海で記録を取る彼女の、揺れる字で秒数が三列。「自分の目で見たら教えてねって言ったら、本当に計ってくれた」','“The girl who used to hide here at lunch.” A correction slip. Page 72 gives whales an extra zero between breaths. She works at sea now. Three columns of seconds wobble down the page. “I said to tell me when she saw for herself. She actually timed them.”'],
    reply: [
      [['一起数一次呼吸','一息ぶん数える','Count one breath together'],['两个人都在三十七秒上偷吸了一口气。店主承认，自己从二十就开始作弊了。','三十七秒で二人ともこっそり息を吸う。店主は二十からずるをしていたそうだ。','You both sneak a breath at 37. The bookseller admits to cheating from 20.'],['三十七秒的鲸','三十七秒の鯨','A 37-second whale']],
      [['找那本书的版次','版を確かめる','Check the edition'],['店主翻出随身的小本，一眼找到了。那一版只进过一本，借阅栏里有七种颜色的笔。','手帳にあった。仕入れは一冊だけ。貸出欄には七色のインク。','One copy in the pocket ledger, seven colors of ink in its lending column.'],['七色借阅栏','七色の貸出欄','Seven inks in a ledger']],
    ],
    end: ['店主把更正表按原折痕收好，打算夹在第七十一页。“翻过去以前，留给下个人猜一猜。”','正誤表は七十一ページに挟むそうだ。「めくる前に、次の人にも当ててもらおう」','The slip will go on page 71. “Give the next reader a chance to guess.”'],
  },
  frame: {
    npc: 'npc:ryokobou-attendant', name: ['白縁', 'White Margin'],
    envelope: ['描图纸糊的方信封，正中透出一把椅子。','透ける正方形の封筒の真ん中に椅子が一脚。','A square of tracing paper with a chair showing through.'],
    start: ['一张小展签别在信上，作品名叫《请坐》，作者栏盖着洗衣店的蓝戳。店里洗了副馆的白帘子，连信一块儿卷在纸筒里送回来。直到布挂起来，才发现筒里还有东西在滚。','小さな展示札に「どうぞお掛けください」。作者欄はクリーニング屋の青い判。別館の白いカーテンと一緒に紙筒で届き、吊るすまで中で転がる音に誰も気づかなかった。','The little label says Take a Seat. The artist is a laundry stamp in blue. The letter came rolled inside the gallery’s clean curtains. Only when they went up did anyone hear something rolling in the tube.'],
    carry: [
      [['迎着光举高','光にかざす','Hold it up to the light'],['椅腿后面还有两条腿。走过一块招牌，六条腿一起变成了绿的。','後ろに脚があと二本。看板の下で六本とも緑になった。','Two more legs behind the chair. Under a shop sign all six turn green.'],['透光的六条腿','透けた六本の脚','Six legs in the light']],
      [['隔着手套摸轮廓','手袋越しになぞる','Trace it through a glove'],['铅笔下得很重，椅背凸出一排木刺似的小点，拐角倒是磨圆了。','鉛筆の跡は深く、背にはささくれのような点々。角だけは丸い。','The pencil has left little splinters along the back and a smooth round corner.'],['磨圆的椅背','丸い背もたれ','A rounded chair back']],
    ],
    door: ['白边正蹲着校展签，接信也只把手升高了半尺。','札の高さを直す白縁が、しゃがんだまま手を少し上げた。','Crouched over a label, White Margin reaches up a few inches.'],
    station: ['白边来车站接信，挑了两张海报之间那块空墙做背景。','駅に来た白縁はポスターの間の白壁を背景に選んだ。','White Margin finds a blank stretch between station posters to stand against.'],
    opened: ['洗衣店爷爷画的是副馆里唯一可以坐的展品。画上坐了个小人，只画了膝盖往下。“去年他来避雨，坐着睡着了。我怕收灯吓醒他，陪着站了四十分钟。”翻面写着：那天我醒着，见你在画我，没敢动。','店のおじいさんが描いたのは別館で唯一座れる作品。人は膝から下だけ。「去年、雨宿りに来て寝ちゃって。起こせずに四十分立ってた」。裏に一行。起きてたよ。描いてる君が見えたから動けなかった。','The laundry man drew the gallery’s only sit-on exhibit, occupied from the knees down. “He fell asleep waiting out a shower. I stood there forty minutes, afraid to turn off the lights.” On the back, I was awake. Saw you sketching me. Didn’t dare move.'],
    reply: [
      [['替画配个展名','題をつける','Suggest a title'],['“《两位模特》？行。那天我脚麻，站姿应该挺有意思。”白边认真记下了尺寸。','「モデル二人？ いいね。足がしびれて面白い格好だったはず」。寸法も控えた。','“Two Models? Good. My legs went numb. Must have been quite a pose.” Down go the dimensions too.'],['两位模特','二人のモデル','Two Models']],
      [['把纸转个方向','絵を横にする','Turn it sideways'],['“哎，横着看，椅子底下那条灰线是我的影子。”白边用手比了一下，还原了当时的距离。','「椅子の下の灰色、横にすると私の影だ」。両手で当時の距離を測る。','“Sideways, that gray line under the seat is my shadow.” Two hands measure how far apart they were.'],['椅下的一条灰','椅子の下の灰色','A gray line beneath a seat']],
    ],
    end: ['白边决定把自己的素描也寄去洗衣店。两张纸拼起来，刚好能看全一个人。','白縁もスケッチを送ることにした。二枚でちょうど一人になる。','White Margin will send the sketch to the laundry. Side by side the two drawings make one whole person.'],
  },
  beat: {
    npc: 'npc:east-jazz-florist', name: ['シンコペ', 'Syncopation'],
    envelope: ['黑纸裁成七寸唱片套，封口有一片干叶。','七インチ盤の黒い袋に押し葉が一枚。','A black seven-inch sleeve sealed with a dry leaf.'],
    start: ['最后一袋邮件刚扎好，拱廊的鼓手才追到邮筒。他说排练散得晚，再说，有一小节死活写不准。说完用鼓槌在邮筒上试了一遍，邮筒肚子里好几封信跟着响。','最後の袋を縛ったところへ、アーケードのドラマーが追いついた。リハが延びて、どうしても書けない小節があったそうだ。ポストを叩いてみせると中の手紙まで鳴った。','The arcade drummer caught up just as the last bag was tied. Rehearsal ran late and one bar refused to go on paper. He tried it on the mailbox. Several letters rattled along inside.'],
    carry: [
      [['踩着拍子走','拍に合わせて歩く','Walk in time'],['走了八步才发现，路口信号灯的滴滴声一直在跟你抢第一拍。','八歩目で気づく。信号の音と一拍目を取り合っている。','Eight steps in, the crossing signal is fighting you for the downbeat.'],['路口的强拍','交差点の強拍','A downbeat at the crossing']],
      [['听听叶子','葉に耳を寄せる','Listen to the leaf'],['叶脉擦着纸，沙沙，停，沙。转过一个弯，末尾那声轻得快听不见了。','葉脈が紙をこする。ササッ、休み、サ。角を曲がると最後の音がかすれた。','Veins brush paper. Shh shh, rest, shh. Around a bend the last note nearly disappears.'],['叶脉的沙沙声','葉脈のかすれ','The hiss of leaf veins']],
    ],
    door: ['小切分把手在围裙上按了两下，赶在门铃的余音里接住信。','シンコペはエプロンで二度手を拭き、ベルが鳴り終わる前に受け取った。','Two pats on an apron and Syncopation catches the letter before the doorbell dies away.'],
    station: ['小切分抱着一捆空花桶跑到站里，一落地，咚，四周都回了头。','空の花桶を抱えたシンコペが駅に駆け込む。置いたらドン、みんなが振り向いた。','Syncopation brings a stack of empty flower buckets to the station. Boom. Every head turns.'],
    opened: ['纸上画了剪刀、水龙头和半扇卷帘门。鼓手搬家前最后一支曲子，想请花店合奏。“嘿！我这双手也上谱了。”小切分照图比划到空白那一小节，忽然笑出了声。“怪不得他写不出。那天我蹲下去系鞋带了。”','譜面にははさみ、蛇口、半開きのシャッター。引っ越し前の最後の一曲に花屋も誘われた。「おっ、この手も楽譜に載った！」。空白の小節で吹き出した。「そりゃ書けない。あの日しゃがんで靴ひも結んでたもん」','Scissors, a tap, half a shutter. One last number before the drummer moves away, featuring the flower shop. “Hey, my hands made the score!” Syncopation mimes it and cracks up at the empty bar. “No wonder. I was tying my shoe.”'],
    reply: [
      [['留一个休止符','休符を置く','Leave a rest'],['小切分把食指竖在嘴前。远处一声喷嚏稳稳落在空拍里。“这位也得署名。”','指を唇に。遠くのくしゃみがぴたりと入る。「この人もクレジットに入れなきゃ」','Finger to lips. A distant sneeze lands squarely in the gap. “Better credit that one too.”'],['休止符里的喷嚏','休符のくしゃみ','A sneeze in a rest']],
      [['拿鞋跟补一拍','かかとを鳴らす','Add a heel tap'],['小切分跟了一脚，鞋带还真松了。这次系了个双结，足足用掉两小节。','つられて踏んだら本当にひもがほどけた。今度は二重結びで二小節。','A second heel answers and a lace comes loose. A double knot costs two full bars.'],['双结的两小节','二重結びの二小節','Two bars for a double knot']],
    ],
    end: ['回信写在叶子背面，短得很。“安可怎么办？卷帘门只能关一次呀。”','葉の裏に短い返事。「アンコールは？ シャッターは一回しか閉められないよ」','The reply fits on the leaf. “What about an encore? We can only close the shutter once.”'],
  },
  clock: {
    npc: 'npc:muginohi-baker', name: ['秒針', 'Second Hand'],
    envelope: ['蜡纸裹着硬纸圆片，边上一圈小牙印。','ろう紙の中に厚紙の円盤。縁に小さな歯形。','A waxed paper disc with tiny tooth marks around the edge.'],
    start: ['邮筒旁搁着只空饼干罐，说明贴在罐底：幼儿园的孩子们用纸板给面包师做了座钟，午睡起来少了一根针。等从枕头底下找出来，小朋友已经全被接走，只剩老师一个人跑来寄。','ポスト脇の空き缶の底に事情が書いてある。園児がパン屋さんに作った時計。お昼寝のあと針が一本足りない。枕の下から出てきた頃にはお迎えも済んで、先生が一人で走ってきた。','A note under an empty cookie tin explains. The preschool made the baker a clock. After nap time a hand was missing. By the time it turned up under a pillow, the teacher had to run the errand alone.'],
    carry: [
      [['捏住圆心','真ん中をつまむ','Pinch the hub'],['一颗铜脚钉顶着手指，稍稍一转，里面传出刮锅底似的沙响。','割りピンを回すと鍋底をこするような音がした。','A turn of the brass fastener makes a pan-scraping sound.'],['黄铜小轴','真鍮の軸','A little brass axle']],
      [['托在手心','手のひらに載せる','Balance it flat'],['跟端刚出炉的点心差不多。拐弯时纸钟往左滑了半寸，险些提前出炉。','焼きたてのお菓子みたいだ。角で少し滑り、もう少しで飛び出すところ。','Like carrying a fresh pastry. It slides half an inch at the corner, almost ready to pop out.'],['掌心的圆盘','手のひらの円盤','A disc on your palm']],
    ],
    door: ['秒针放下粉笔，瞟了一眼表。“你比我画完这只曲奇快了两秒。”','秒針がチョークを置く。「クッキーを描き終えるより二秒速かったね」','Second Hand puts the chalk down. “You beat my cookie drawing by two seconds.”'],
    station: ['秒针赶到站台边，围巾还没系好，先核了一遍站钟。','マフラーも結ばずに駅に来た秒針がまず駅の時計と時刻を合わせた。','Scarf still trailing, Second Hand stops to check the station clock.'],
    opened: ['钟面上十二个格子全写着“三点”。老师另夹了张条子，问麦之灯明年还肯不肯带孩子们做面包。“上回我让他们等面团长大。有个小家伙趴那儿守了一下午，连点心都忘了吃。”秒针把长针拨了一圈。“这回几时都赶得上了。”','十二の目盛りが全部三時。先生は来年もパン作りを頼めるかと書いている。「この前、生地が育つまで待ってねって言ったら、一人おやつも忘れて見張っててさ」。長針を一周。「これでいつでも間に合う」','All twelve hours say three. Can the class bake here again next year? “Last time I said wait for the dough to grow. One kid stood guard all afternoon and missed snack time.” A spin of the hand. “Can’t miss it now.”'],
    reply: [
      [['替钟报时','時報を鳴らす','Chime the hour'],['第三声刚落，秒针准时从口袋掏出半块曲奇，愣了一下。原来那半块早吃了。','三つ目の音でポケットへ。残り半分のクッキーはもう食べたんだった。','On the third chime a hand dives for half a cookie. Already eaten, it turns out.'],['空口袋的三点','空っぽの三時','Three o’clock in an empty pocket']],
      [['试着倒拨','逆に回す','Turn it backwards'],['“还是三点！”秒针在背面画了一个倒着写的三，给从钟后面看的孩子。','「やっぱり三時！」裏から見る子のために鏡文字の三を描いた。','“Still three!” A backwards three goes on the back for kids peeking round.'],['反过来的三','裏返しの三','A backwards three']],
    ],
    end: ['回条上写着：来吧。下次做发得慢的那种，咱们中间先睡一觉。','返事は「おいで。今度はゆっくり膨らむパンにして、一緒に昼寝しよう」。','The note back reads, Come along. Let’s try a slow rise and take a nap in the middle.'],
  },
  wind: {
    npc: 'npc:skyport-pier-staff', name: ['ツナ', 'Hawser'],
    envelope: ['防水信封鼓鼓的，寄件处写着海拔。','膨らんだ防水封筒。差出人欄には高度。','A plump waterproof envelope. The return address is an altitude.'],
    start: ['邮戳叠了三层，最上头那枚还沾着盐。飞艇上的见习生托地勤寄信，偏赶上侧风，飞艇绕着云港多兜了两圈。落地交班一忙，信也跟着值班夹板又上了一次天。','消印が三つ重なり、一番上には塩。飛行船の実習生が地上係に託した手紙だ。横風で雲港を二周余計に回り、交代のどさくさで手紙は勤務板ともう一度空へ。','Salt crusts the last of three postmarks. An airship trainee sent this via ground crew. Crosswinds added two laps of the port. In the rush to change shifts the letter went up again on a clipboard.'],
    carry: [
      [['压在帽檐下','つばに挟む','Pin it under a cap brim'],['风一抬，信封就想连帽子一块儿带走。把帽檐转到脑后果然好多了。','風が帽子ごと持っていきそうだ。つばを後ろにしたら落ち着いた。','A gust wants the cap too. Turning it backwards really does help.'],['朝后的帽檐','後ろ向きのつば','A backwards cap']],
      [['用提绳兜住','持ちひもを回す','Loop the handle round it'],['打到第二个结才发现，信封自己也拴着一根细细的保险绳。','二つ目の結び目で気づく。封筒にも細い命綱がついている。','Two knots in, you spot a tiny safety line on the letter itself.'],['信的保险绳','手紙の命綱','A lifeline for a letter']],
    ],
    door: ['阿缆空出两根指头捏住信，另一只手还在不紧不慢地盘绳。','ツナは指二本で受け取り、片手でゆっくり綱を巻き続ける。','Hawser takes it with two fingers, still coiling rope with the other hand.'],
    station: ['阿缆来站厅取信，先抬头看了看屋梁。“这儿总算没鸟惦记我的帽子。”','駅まで来たツナは梁を見上げた。「ここなら鳥に帽子を狙われずに済む」','Hawser checks the station rafters. “At least no gulls here want my hat.”'],
    opened: ['里面是一张从空中拍的相片。塔尖橙灯底下，有个人躺在栈桥上，四肢摊平。背后写着：师父，头一次独立靠塔，忙完才看见你，吓得我一宿没睡。阿缆摸摸鼻子。“我教他靠稳了给个大字。旗子卡住了，只好拿自己摆。”','空撮写真の橙の灯の下、桟橋に大の字の人。裏には「初めて一人で接塔したあと先生に気づき、心配で一晩眠れませんでした」。ツナが鼻をこする。「無事なら大の字って教えたんだ。旗が引っかかってね」','In the photo from above, a figure lies spread-eagled below the orange beacon. “First solo docking. Only saw you afterwards, Chief. Worried all night.” Hawser rubs his nose. “Promised him a big X for all secure. Flag jammed. Had to improvise.”'],
    reply: [
      [['伸开手脚比一比','両手足を広げる','Try the pose'],['“对，再往左歪点。”阿缆退了几步，终于承认从上面看确实有点吓人。','「そう、もう少し左」。離れて見て、確かに怖いと認めた。','“A little to the left.” A few steps back and Hawser concedes it looks alarming.'],['歪向左的大字','左に傾いた大の字','A lopsided X']],
      [['看照片里的海鸟','写真の海鳥を見る','Look at the gull'],['“这家伙倒看明白了。”鸟站在阿缆肚子上，爪子底下依稀是半块面包。','「こいつはわかってる」。お腹に乗った鳥の足元にパンが半分。','“That one got it.” On Hawser’s stomach a gull stands guard over half a roll.'],['搭便船的海鸟','相乗りの海鳥','A hitchhiking gull']],
    ],
    end: ['阿缆借了支笔，在照片边上郑重补了一行小字：人好，帽子好。恭喜单飞。','借りたペンで余白に一筆。本人無事、帽子無事。独り立ちおめでとう。','A borrowed pen adds, Crew fine. Hat fine. Congratulations on your first solo.'],
  },
  pocket: {
    npc: 'npc:lumiere-buyer', name: ['千ひだ', 'Pleats'],
    envelope: ['两层衬布缝成的信封，针脚一长一短。','裏地を二枚、長短の縫い目で合わせた封筒。','Two layers of lining, stitched long and short.'],
    start: ['没有邮票，缝了一枚旧纽扣。邮筒边的裁缝说，这封信是母亲生前留给徒弟的。搬铺子收拾碎布，才在一件样衣的口袋里摸到。口袋实在太深，手肘都得埋进去。','切手の代わりに古いボタン。仕立屋の母がお弟子さんに遺した手紙だ。移転で端切れを片づけて、見本服のポケットから出てきた。肘まで入る深さだったという。','An old button for a stamp. The tailor’s late mother left this for her apprentice. Moving shop, they found it in a sample dress with a pocket deep enough to swallow an elbow.'],
    carry: [
      [['顺着布纹折好','地の目に沿って畳む','Fold along the grain'],['折痕一松就自己弹回去。薄薄的料子脾气很硬，一路都想舒展。','折ってもすぐ戻る。薄いのに、道中ずっと伸びをしたがる生地だ。','The crease springs open. Such thin stuff, so determined to stretch.'],['弹开的折痕','ほどけた折り目','A springy crease']],
      [['让它搭在腕上','手首に掛ける','Drape it over a wrist'],['衬布滑下来半寸，缝里的银线闪了一下。稍稍转手，银色又成了灰。','少しずれて銀糸が光った。手を返すともう灰色だ。','A flash of silver at the seam turns gray with a twist of the wrist.'],['转腕的银线','手首の銀糸','Silver on a wrist']],
    ],
    door: ['千褶把人台侧过去，借镜子旁一小圈暖光认针脚。','千ひだがボディを横に向け、鏡の脇の暖色の灯で縫い目を読む。','Pleats turns a mannequin aside to read the stitches in the warm mirror light.'],
    station: ['千褶在站厅白灯下接过信，没看署名，先摸了摸锁眼。','駅の白い灯の下、千ひだは名前を見る前にボタン穴に触れた。','Under white station lights Pleats feels the buttonhole before checking the name.'],
    opened: ['“老师傅最后几年眼花，短针脚都交给我。这一排短的是我缝的。”线拆开，一张皱巴巴的纸样，画的是她们争过好多回的裙袋。老师嫌大，千褶非要装得下一本书。纸样外沿又放了两指，写着：试了，精装的也行。','「晩年は目が弱って、細かいところは私。この短い針目、私のだ」。中から何度も言い合ったスカートのポケットの型紙。大きすぎると言う先生と、本を入れたい千ひだ。さらに指二本ぶん広い。試したよ、上製本も入る。','“Her eyes went. I did the tiny stitches. These are mine.” A crumpled pattern for the skirt pocket they argued over for years. Too big, said the teacher. It must fit a book, said Pleats. Two fingers wider now. Tried it. Even hardbacks.'],
    reply: [
      [['帮忙撑开纸样','型紙を広げる','Hold the pattern open'],['千褶把手往里一放，五指全张开，还剩一点空位。“这里刚好搁把钥匙。”','指をいっぱいに開いても隙間がある。「鍵も入るね」','Even with fingers splayed there’s a little space. “Room for keys.”'],['钥匙的位置','鍵の居場所','Room for keys']],
      [['替她收好拆下的线','抜いた糸を巻く','Save the thread'],['千褶比着长短把线绕在扣子上。“够了，够我把这只口袋先疏缝一遍。”','糸をボタンに巻いて測る。「足りる。しつけができる」','Pleats winds it round the button. “Enough. Just enough to baste it.”'],['绕线的纽扣','糸巻きのボタン','A button spool']],
    ],
    end: ['她把纸样贴在大衣外侧，来回走了两趟。第二趟，手已经很自然地插了进去。','コートに型紙を当て二往復。二度目にはもう自然に手を入れていた。','Two turns with the pattern pinned against her coat. On the second her hand slips in by habit.'],
  },
  grid: {
    npc: 'npc:crystal-exchange-clerk', name: ['マス目', 'Grid'],
    envelope: ['方格信纸折成公函，收件人栏只画了一副眼镜。','方眼紙の公文書。宛名は眼鏡の絵だけ。','An official-looking grid. A pair of glasses for an address.'],
    start: ['这封信在市集的失物箱里躺了两天。每个来认领眼镜的人都被请来看一眼，直到送饭的大叔经过，说这画的是每天最后一个还饭盒的人，镜腿上那圈白胶布错不了。','二日間、市の落とし物箱にいた手紙。眼鏡を探す人に片っ端から見せた末、弁当屋のおじさんが見抜いた。毎日最後に箱を返す人だ。つるの白いテープに見覚えがある。','Two days in market lost property. Everyone missing glasses got a look. The lunch courier knew that white tape on the arm. The last person to return a lunch box every day.'],
    carry: [
      [['把格线对齐','ます目をそろえる','Align the squares'],['两边一对，偏偏中间多出半格。那半格给人画了一颗胖豌豆，刚好塞满。','真ん中に半ます余る。丸い豆が一粒、ぴったり入っていた。','Half a square left over in the middle. A plump green pea fits exactly.'],['半格豌豆','半ますの豆','Half a square of pea']],
      [['找信上的编号','番号を探す','Find a serial number'],['背面有个六，也可能是九。数字底下那条横线，被邮戳盖成了一小截虚线。','裏に六、いや九かも。下線が消印で点線になっている。','Six on the back. Or nine. The postmark has turned the underline into a dash.'],['六和九之间','六と九の間','Between six and nine']],
    ],
    door: ['齐格抽出灰板往信下一垫，习惯性地问：“一式几份？”','マス目は灰色の板を敷いて、つい「何部ですか」。','Grid slips a gray board underneath. “How many copies?”'],
    station: ['齐格快步穿过站厅，铅笔还架在耳朵上。“总共一件，对吧？”','鉛筆を耳に挟んだマス目が駅を横切る。「全部で一点ですね？」','Grid strides across the concourse, pencil behind one ear. “One item in total, correct?”'],
    opened: ['标题是《隔板越界调查结案书》。饭店新来的学徒把齐格退回去的饭盒挨个试过，终于查出豌豆老滚进鱼那格的缘故。盒盖上刻了方向，齐格每天都盖反了。末尾另起一行：您提过的分格布丁，明天开试。','「仕切り越境調査報告」。弁当屋の新人が返却箱を全部試して、豆が魚の区画に入る謎を解いた。蓋に矢印。毎日逆だった。追伸、ご提案の区切りプリン、明日試作します。','Report on Border Crossings. The new lunch apprentice tested every returned box. Peas kept getting in with the fish because Grid put the lid on backwards. Every day. P.S. Trials of your segmented pudding begin tomorrow.'],
    reply: [
      [['替结案书签收','受領のサインをする','Witness the report'],['齐格在见证栏旁画了箭头，郑重地把纸转过来。这回两个人都看清了方向。','立会欄に矢印を描き、丁寧に紙を回す。今度は二人とも向きを確認した。','Grid draws an arrow and solemnly turns the sheet. Both parties verify the orientation.'],['见证栏的箭头','立会欄の矢印','A witness arrow']],
      [['问布丁怎么分','プリンの内訳を聞く','Ask about the pudding'],['“三格焦糖，一格布丁。”齐格扶了扶眼镜。“比例是我填的，没写反。”','「カラメル三つにプリン一つ」。眼鏡を直す。「比率は私が記入。逆じゃありません」','“Three parts caramel, one part custard.” Grid adjusts the glasses. “My figures. Correct way round.”'],['三格焦糖','三ますのカラメル','Three squares of caramel']],
    ],
    end: ['结案书折回原样。齐格还有个疑点没说出口，走出两步又回头：“可我中午吃的是肉啊。”','紙を畳んで二歩。振り返った。「でも今日のお昼、お肉でしたよ」','Two steps away, Grid turns back. “But my lunch was pork.”'],
  },
  roof: {
    npc: 'npc:twin-towers-usher', name: ['雲尺', 'Cloud Ruler'],
    envelope: ['航空信封的红蓝边上，一格一格画满了窗。','航空便の赤と青の縁に小窓がずらり。','Little windows fill the red and blue airmail border.'],
    start: ['信在邮筒里塞了两次都退出来。第三次，寄信的小男孩才肯把搭好的纸房子压扁。屋顶有点不服气，取信时又顶开一条缝，能看见里面用蜡笔涂得很厚的一小片黄。','ポストから二度はみ出して、三度目に男の子はやっと紙の家を畳んだ。受け取る頃には屋根がまた少し浮いている。隙間にクレヨンを塗り重ねた黄色。','Twice the box spat it out. On the third try the boy agreed to flatten his paper house. The roof has sprung open again. A sliver of thick yellow crayon shows inside.'],
    carry: [
      [['护住屋脊','屋根を守る','Shield the roof'],['屋脊抵住掌心，一长一短两根烟囱慢慢立了起来。矮的那根还冒着棉线烟。','手の中で長短二本の煙突が立った。低い方には木綿糸の煙。','Two chimneys stand up in your palm. Cotton smoke curls out of the shorter one.'],['棉线炊烟','糸の煙','Cotton smoke']],
      [['托住地基','土台を支える','Support the base'],['底下用半张算术卷加固过，红笔批的“再想想”正好横在大门上方。','算数の答案で補強してある。玄関の上に赤で「もう一度考えて」。','Half a math quiz holds the floor up. “Think again,” in red over the front door.'],['算术卷门楣','算数の玄関','A math-paper lintel']],
    ],
    door: ['云尺蹲到和纸窗一样高，先往里瞄了一眼。“这回轮到我往上看了。”','雲尺が窓の高さにしゃがむ。「今度は僕が見上げる番だ」','Cloud Ruler crouches level with the paper window. “My turn to look up.”'],
    station: ['云尺带着折好的全景图来到车站，在长椅上给房子找了块平地。','畳んだパノラマ図を持って駅に来た雲尺がベンチに平地を探した。','Cloud Ruler brings a folded panorama to the station and finds level ground on a bench.'],
    opened: ['上个月云尺带一个孩子绕展望厅走了三圈，也没在高楼缝里找见他家。今天门一掀，地板上写着：我从厨房看见你了。小窗里那一点黄，是两座塔之间刚好露头的指示棒。“这孩子，把我画得比一条船还小。”','先月、展望室を三周してもビルの間にあの子の家を見つけられなかった。床に「台所からお兄さん見えたよ」。窓の黄色は双塔の間にのぞく指示棒。「船よりちっちゃく描かれちゃった」','Three laps of the observatory last month and they never found the boy’s house. On the floor, “I saw you from our kitchen.” The yellow dot is a pointer between the towers. “He’s made me smaller than a boat.”'],
    reply: [
      [['从厨房往外看','台所からのぞく','Look out from the kitchen'],['云尺赶紧把指示棒举高。透过针尖大的窗，黄色一下占满了整片天。','指示棒が上がる。針の穴ほどの窓いっぱいに黄色い空。','Up goes the pointer. Through the pinhole window the entire sky is yellow.'],['厨房的黄天','台所の黄色い空','A yellow kitchen sky']],
      [['给地图添个点','地図に印をつける','Mark the map'],['两人拿烟囱对桥，终于在地图折缝里找到那间厨房。铅笔刚落，屋子就藏进去了。','煙突と橋を合わせると折り目に台所があった。鉛筆を置くともう隠れた。','Lining up chimney and bridge reveals a kitchen in a crease. The pencil tip eclipses it.'],['折缝里的家','折り目の家','Home in a crease']],
    ],
    end: ['“明天得换左手指路了。”云尺腾出右手，练习朝一间很远的厨房挥手。','「明日は左手で案内だ」。右手で遠い台所に手を振る練習を始めた。','“Left hand for tours tomorrow.” With the right, Cloud Ruler practices waving at a faraway kitchen.'],
  },
  blue: {
    npc: 'npc:canal-dyer', name: ['藍さん', 'Indigo'],
    envelope: ['白信封下沿晕开一道水蓝，像涨过潮。','白い封筒の裾に水色の潮の跡。','A pale blue tide mark stains the foot of a white envelope.'],
    start: ['信晾在邮筒背风的那一面，两枚木夹子各夹一角。昨晚运河边的澡堂换了门帘，老板娘写好信，拿湿手巾当镇纸。等想起来，字都游到纸背上去了，只好重新描一遍。','ポストの風下で手紙が木のピンチ二つに干されている。昨夜のれんを替えた銭湯のおかみが濡れ手ぬぐいを文鎮にした。字が裏まで泳いでしまい、なぞり直したそうだ。','Two wooden pegs hold a letter to dry behind the mailbox. The bathhouse keeper changed the curtain last night and used a damp towel for a paperweight. The words swam through the page. She had to trace them all again.'],
    carry: [
      [['连夹子一起带走','ピンチごと運ぶ','Keep the pegs on'],['夹子一碰一响，像澡堂更衣柜的小木牌。左边那只还带着点肥皂味。','下駄箱の木札みたいに鳴る。左は少し石鹸の匂い。','They click like wooden locker tags. The left one smells faintly of soap.'],['肥皂香的木夹','石鹸の香るピンチ','A soapy wooden peg']],
      [['托着纸角吹干','角を持って乾かす','Blow the corners dry'],['水痕从深到浅退了半指，停在一枚蓝指印旁边。再吹就不动了。','水の跡は少し引き、青い指紋の隣で止まった。もう動かない。','The tide recedes half a finger and stops beside a blue fingerprint. No amount of blowing shifts it.'],['退潮的指印','引き潮の指紋','A fingerprint at low tide']],
    ],
    door: ['阿靛掀开布帘，先用手背碰了碰纸角。“嗯，干透了。”','藍さんはのれんを上げ、手の甲で角に触れた。「うん、乾いた」','Indigo lifts the curtain and tests the corner with a knuckle. “Dry all through.”'],
    station: ['阿靛从车站飞檐底下探出头，袖口还吊着一根没拆完的扎线。','駅の軒下から藍さんが顔を出す。袖に絞り糸が一本ぶら下がっている。','Indigo peers out under the station eaves, a loose tie-dye thread dangling from one cuff.'],
    opened: ['信里夹着块淡得几乎看不出蓝的布。阿靛头一年学染，手忙脚乱漏扎了一道，澡堂便宜收了当门帘。一挂就是十二年。老板娘问，剪下的旧帘能不能染回头一年的颜色？“难喽。头一年我哪知道怎么染成那样的。”','かすかに青い布切れ。修業一年目、絞りを一つ忘れ、銭湯が安く引き取ったのれんだ。十二年使った布を最初の色に戻せるかとある。「難しいねえ。一年目だよ。どうやってあの色になったやら」','A scrap barely blue. In year one Indigo missed a tie and the baths bought the curtain cheap. Twelve years on, could the cloth be dyed its original shade? “Tricky. First year. Haven’t a clue how I managed that color.”'],
    reply: [
      [['翻开缝边','縫い代を開く','Open the hem'],['针眼底下藏着发亮的一线深蓝。阿靛把它和指甲缝对了对。“差两缸。”','針穴の下に濃い青。爪の間と比べて「あと二回だ」。','Glossy blue under the stitches. Indigo checks it against a fingernail. “Two dips short.”'],['缝里的一线靛','縫い目の藍','Indigo in the seam']],
      [['照着光看','透かして見る','Look through it'],['薄的那块透出一弯月牙，是十二年来大家习惯伸手掀帘的地方。','薄い三日月が透ける。十二年間みんなが手を掛けたところだ。','A pale crescent shows through where hands lifted the curtain for twelve years.'],['手心磨出的月牙','手の跡の三日月','A hand-worn moon']],
    ],
    end: ['阿靛回了个口信，说先来泡一回，顺便看看新帘子。旧的留着，别忙着剪小。','返事は、まずひとっ風呂浴びて新しいのを見るから、古いのはまだ切らずにいて、だそうだ。','Word back is, I’ll come for a soak and a look at the new one. Don’t cut up the old one just yet.'],
  },
  hush: {
    npc: 'npc:grand-theater-usher', name: ['ベルベット', 'Velvet'],
    envelope: ['暗红信封贴了两片小圆毡，落地也没声音。','深紅の封筒に丸いフェルトが二つ。落ちても無音。','Two felt dots on a crimson envelope. It lands without a sound.'],
    start: ['邮袋倒空了，底下还贴着这么一封。封口的毡片勾住了里衬。信是修座椅的木匠写的，怕惊动排练，特地在纸里裹了层软布。写在外头的座号很熟，末排，靠墙，十七。','空の郵袋の底に一通。フェルトが裏に引っかかった。椅子を直す職人が稽古の邪魔をしないよう布まで挟んだ手紙だ。外に見慣れた席番。最後列、壁際、十七番。','One letter clings to the empty mailbag, felt caught on the lining. The seat carpenter even padded it to spare the rehearsal any noise. A familiar address. Back row, by the wall, seventeen.'],
    carry: [
      [['放轻脚步','足音を忍ばせる','Tread softly'],['鞋底轻下来，衣角反倒响了。再走几步，连布料擦过信封的声音也分得清了。','足音が消えると裾が鳴る。じきに布と封筒のこすれる音までわかる。','With quiet soles your coat sounds loud. Soon you can hear fabric rubbing paper.'],['衣角的窸窣','裾の音','A rustling hem']],
      [['试试毡片','フェルトを試す','Test the felt'],['让它从半寸高的地方落回手上。果然，听得见的只有自己等那一下时吸的气。','少し浮かせて手に落とす。聞こえたのは待つ間に吸った息だけ。','You drop it an inch into your palm. All you hear is the breath you took waiting.'],['等声音的一口气','音を待つ一息','A listening breath']],
    ],
    door: ['绒绒侧身让开入口，把小灯压得很低，光正好兜住那个座号。','ベルベットは入口で身を引き、席番だけを小さな灯で照らした。','Velvet steps aside, a little lamp held low enough to catch just the seat number.'],
    station: ['绒绒提着小灯来站里接信，走过一整排长椅，一位打瞌睡的客人也没惊动。','小さな灯を手に駅へ来たベルベットは、ベンチの居眠り客を一人も起こさなかった。','Velvet comes down to the station with a little lamp, passing a whole bench of sleepers without waking one.'],
    opened: ['“十七号不响了？”绒绒看了两遍。那把椅子一听见大提琴的低音就跟着哼，木匠找了半年，才找到扶手里一颗松掉的螺帽。螺帽也寄来了。“以前我休息就坐那儿。遇上不熟的曲子，它总比我先知道什么时候进。”','「十七番、もう鳴らないの？」チェロの低音に合わせて歌う椅子。半年かけて見つけた肘掛けの緩いナットが同封されていた。「休憩はいつもあそこ。知らない曲だと私より先に出番がわかるの」','“Seventeen won’t sing anymore?” The chair would hum along with the cello. Six months to find one loose nut in the armrest. Here it is. “My break seat. With unfamiliar music it always knew when to come in before I did.”'],
    reply: [
      [['轻哼一个低音','低い音を出す','Hum a low note'],['绒绒把螺帽放在信纸上，纸面细细地颤起来。“嗯，还是老调子。”','紙にナットを載せると細かく震えた。「うん、いつもの音」','The nut trembles on the paper. “Same old tune.”'],['纸上的低音','紙の上の低音','Bass on paper']],
      [['给它谢个幕','お辞儀をする','Take a bow for it'],['绒绒把小灯圈在螺帽周围，两只手指轻轻碰了三下，算是末排的掌声。','ナットに丸い光。指を三度合わせて最後列の拍手を送った。','A tiny spotlight, three fingertip taps. Applause from the back row.'],['指尖的掌声','指先の拍手','Fingertip applause']],
    ],
    end: ['螺帽进了绒绒的口袋。往回走到第三步，碰上了钥匙，叮的一声，比从前高了八度。','ポケットに入れて三歩目。鍵に当たってチン。前より一オクターブ高い。','Three steps with the nut in Velvet’s pocket and it strikes a key. Ping. An octave higher.'],
  },
};
