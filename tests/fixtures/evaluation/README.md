# 認識と提案の評価用の写真

[結果と見方](../../../docs/verification/detection-accuracy.md)

写真134枚と正解です。長辺640px以内に縮小し、メタデータを除いて再エンコードしました。テスト専用で、サイトからは配信しません。

写真は [Open Images V7](https://storage.googleapis.com/openimages/web/index.html) で配布されているもので、各ページに [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) と記載されています。正解の枠は Open Images の注釈([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))をもとに、1枚ずつ見て選び、写っている種類を補いました。

`labels.json` の項目は次のとおりです。

- `group` 場面。`people` は何人かが同じくらいの大きさで写る写真、`scene` は何も検出してほしくない写真。
- `set` `tune` はしきい値を決めるとき、`check` は最後に確かめるときに使う。
- `main`・`box` 主役の種類と、左・上・右・下の位置(写真の幅と高さを1とした値)。`people` では、いちばん背の高い枠の6割以上の人を全員囲む枠。
- `present` 写っていて、検出されても誤りとしない種類。花は `plant`、小物は `goods` とする。

## 出典

| ファイル | 写真 | 作者 |
| --- | --- | --- |
| person-01.jpg | [RakutenExpo 2015 : Best Pictures](https://www.flickr.com/photos/priceminister/19310341570) | [priceminister](https://www.flickr.com/people/priceminister/) |
| person-02.jpg | [IMG\_2170](https://www.flickr.com/photos/dandro/3905802639/in/set-72157622202931913) | [mr. dandro](https://www.flickr.com/people/dandro/) |
| person-03.jpg | [Animal Health Inspections 1](https://www.flickr.com/photos/agriculturede/7537668176) | [Delaware Agriculture](https://www.flickr.com/people/agriculturede/) |
| person-04.jpg | [Gabrielle Carey, first Orange County Archivist, circa 1984](https://www.flickr.com/photos/ocarchives/3008519168) | [Orange County Archives](https://www.flickr.com/people/ocarchives/) |
| person-05.jpg | [An Uros of Lake Titicaca](https://www.flickr.com/photos/jdg40/9290144908) | [Jonny Green](https://www.flickr.com/people/jdg40/) |
| person-06.jpg | [Untitled](https://www.flickr.com/photos/bfishadow/6549370273) | [bfishadow](https://www.flickr.com/people/bfishadow/) |
| person-07.jpg | [Kathy in front of house](https://www.flickr.com/photos/statefarm/14536536972) | [State Farm](https://www.flickr.com/people/statefarm/) |
| person-08.jpg | [Vijay Kumar](https://www.flickr.com/photos/47237198@N06/11497889005) | [MIT OEIT](https://www.flickr.com/people/47237198@N06/) |
| person-09.jpg | [Kathleen Edwards](https://www.flickr.com/photos/126952119@N07/19911657749) | [Levi Manchak](https://www.flickr.com/people/126952119@N07/) |
| person-10.jpg | [Cambodian Fisherman](https://www.flickr.com/photos/alex-photos/420168351) | [alex.ch](https://www.flickr.com/people/alex-photos/) |
| person-11.jpg | [More Ripping](https://www.flickr.com/photos/pierce-martin/8642272730) | [Pierce Martin](https://www.flickr.com/people/pierce-martin/) |
| person-12.jpg | [FRONTTALKS-2014-09-19-0038](https://www.flickr.com/photos/52312212@N06/15270962196) | [sergey.zwezdin](https://www.flickr.com/people/52312212@N06/) |
| person-13.jpg | [The Legend](https://www.flickr.com/photos/vighi/2142165145) | [Vikas D. Nambiar](https://www.flickr.com/people/vighi/) |
| people-01.jpg | [RMB\_7580](https://www.flickr.com/photos/isafmedia/16517909020) | [ResoluteSupportMedia](https://www.flickr.com/people/isafmedia/) |
| people-02.jpg | [AMM\_0051\_010314](https://www.flickr.com/photos/am1974/12862997525) | [Artur Malinowski](https://www.flickr.com/people/am1974/) |
| people-03.jpg | [MGP Practice - Wednesday - Parliament Square (42)](https://www.flickr.com/photos/jackiom/15000191472) | [Jack\_IOM](https://www.flickr.com/people/jackiom/) |
| people-04.jpg | [Beach Polo](https://www.flickr.com/photos/bnovak/5996732293) | [Bernhard Novak](https://www.flickr.com/people/bnovak/) |
| people-05.jpg | [Danses d'Andalusia 1.jpg](https://www.flickr.com/photos/premsasabadell/9696938833) | [Premsa Ajuntament de Sabadell](https://www.flickr.com/people/premsasabadell/) |
| people-06.jpg | [\_MG\_1604](https://www.flickr.com/photos/36236358@N08/6252004703) | [ace\_eca41](https://www.flickr.com/people/36236358@N08/) |
| people-07.jpg | [Peale tunde](https://www.flickr.com/photos/masterplaan/2195617514) | [Joonas Plaan](https://www.flickr.com/people/masterplaan/) |
| people-08.jpg | [Martin & Karro's wedding](https://www.flickr.com/photos/robertnyman/2881229085) | [Robert Nyman](https://www.flickr.com/people/robertnyman/) |
| people-09.jpg | [YoungRoyalty-02.JPG](https://www.flickr.com/photos/aforum/2421025634) | [Carnaval.com Studios](https://www.flickr.com/people/aforum/) |
| people-10.jpg | [Family Segway Tour  !!!! #nofilter #funnnn](https://www.flickr.com/photos/gustavthree/7563995410) | [petrr](https://www.flickr.com/people/gustavthree/) |
| food-01.jpg | [Shoyu #ramen for dinner last night. #food #foodpics #instafood #instagood #iphonesia #myfab5 #nomnomnom #pdx](https://www.flickr.com/photos/photosbybonbon671/16269940393) | [photosbybonbon671](https://www.flickr.com/people/photosbybonbon671/) |
| food-02.jpg | [movenpick ice cream](https://www.flickr.com/photos/suhakri/3845825768) | [suhakri\_hsu](https://www.flickr.com/people/suhakri/) |
| food-03.jpg | [P1040885](https://www.flickr.com/photos/kennejima/3921480734/) | [kennejima](https://www.flickr.com/people/kennejima/) |
| food-04.jpg | [Roasted brussels sprouts &#64; Emeril's Italian Table](https://www.flickr.com/photos/lehighvalleypa/11345011076) | [Lehigh Valley, PA](https://www.flickr.com/people/lehighvalleypa/) |
| food-05.jpg | [藝奇新日本料理](https://www.flickr.com/photos/linsinchen/7098314907) | [Sinchen.Lin](https://www.flickr.com/people/linsinchen/) |
| food-06.jpg | [homemade falafel](https://www.flickr.com/photos/notahipster/4873884337) | [Stacy Spensley](https://www.flickr.com/people/notahipster/) |
| food-07.jpg | [Cuban-style beef picadillo w/ beans + rice, but if you call it &quot;chili&quot; I won't be offended.](https://www.flickr.com/photos/washingtoncanard/17793170638) | [William Beutler](https://www.flickr.com/people/washingtoncanard/) |
| food-08.jpg | [#12 紅燒牛肉麵(200)，肉挺多湯頭也ok呢！](https://www.flickr.com/photos/110295958@N06/11331430703) | [ChingHua Chung](https://www.flickr.com/people/110295958@N06/) |
| food-09.jpg | [IHOP](https://www.flickr.com/photos/67307044@N05/6130590393/) | [sm0re](https://www.flickr.com/people/67307044@N05/) |
| food-10.jpg | [Hunan Spicy Lamb at Chef's Experience China Bistro](https://www.flickr.com/photos/pointnshoot/501390837) | [pointnshoot](https://www.flickr.com/people/pointnshoot/) |
| food-11.jpg | [Paneer Pound Cake](https://www.flickr.com/photos/dkudua/5549148864) | [Divya Kudua](https://www.flickr.com/people/dkudua/) |
| food-12.jpg | [DSC\_0190](https://www.flickr.com/photos/_temaki_/4016108164) | [temaki](https://www.flickr.com/people/_temaki_/) |
| phone-01.jpg | [HTC One](https://www.flickr.com/photos/uprating/11635469925) | [Jeff Blackler](https://www.flickr.com/people/uprating/) |
| phone-02.jpg | [Galaxy Note Edge Review](https://www.flickr.com/photos/iannnnn/16296906768) | [iannnnn](https://www.flickr.com/people/iannnnn/) |
| phone-03.jpg | [Ovi maps, tells you which lane to go in](https://www.flickr.com/photos/cmmorrison/4615021698) | [mac morrison](https://www.flickr.com/people/cmmorrison/) |
| phone-04.jpg | [Wahoo RFLKT - so smart](https://www.flickr.com/photos/glorycycles/14591844219) | [Glory Cycles](https://www.flickr.com/people/glorycycles/) |
| phone-05.jpg | [Blackberry Curve 8520](https://www.flickr.com/photos/morrissey/3879107434) | [Jorge Gobbi](https://www.flickr.com/people/morrissey/) |
| phone-06.jpg | [iPhone4Sシリコンジャケット](https://www.flickr.com/photos/yto/6269510306) | [Tatsuo Yamashita](https://www.flickr.com/people/yto/) |
| phone-07.jpg | [Smartphone with Boots](https://www.flickr.com/photos/unitedsoybean/9622244501) | [United Soybean Board](https://www.flickr.com/people/unitedsoybean/) |
| phone-08.jpg | [DSCN2740\_2](https://www.flickr.com/photos/carrotmadman6/5605252709) | [carrotmadman6](https://www.flickr.com/people/carrotmadman6/) |
| phone-09.jpg | [My mobile satnav](https://www.flickr.com/photos/jamescridland/6129777415) | [James Cridland](https://www.flickr.com/people/jamescridland/) |
| phone-10.jpg | [myTunes](https://www.flickr.com/photos/gcfairch/4369207709) | [Geoffrey Fairchild](https://www.flickr.com/people/gcfairch/) |
| phone-11.jpg | [iphone pics 001](https://www.flickr.com/photos/ginnylgorman/11220364134) | [Ginny Lacey Gorman](https://www.flickr.com/people/ginnylgorman/) |
| phone-12.jpg | [BU &quot;suspicious package&quot; text](https://www.flickr.com/photos/alshain49/8657097562) | [Mark Zastrow](https://www.flickr.com/people/alshain49/) |
| drink-01.jpg | [Café au lait](https://www.flickr.com/photos/wordridden/3398606986) | [Jessica Spengler](https://www.flickr.com/people/wordridden/) |
| drink-02.jpg | [Chocolove](https://www.flickr.com/photos/adhipras/12005421176) | [Adhi Prasetia](https://www.flickr.com/people/adhipras/) |
| drink-03.jpg | [Lecker Kaffee](https://www.flickr.com/photos/marsboot/6168759046) | [M. Schmid](https://www.flickr.com/people/marsboot/) |
| drink-04.jpg | [Old Fashioned](https://www.flickr.com/photos/carlos-pacheco/17155516434) | [Carlos Pacheco](https://www.flickr.com/people/carlos-pacheco/) |
| drink-05.jpg | [Coffee Art in 3D](https://www.flickr.com/photos/qqjawe/8452733327) | [JC Awe](https://www.flickr.com/people/qqjawe/) |
| drink-06.jpg | [Margherita time!](https://www.flickr.com/photos/grahamhills/14501692256) | [Graham Hills](https://www.flickr.com/people/grahamhills/) |
| drink-07.jpg | [for two](https://www.flickr.com/photos/64148767@N00/14667011165) | [essie](https://www.flickr.com/people/64148767@N00/) |
| drink-08.jpg | [#wisky #wolf #blood naaah im f..ing with ya.](https://www.flickr.com/photos/2top/8755930138) | [2 TOP](https://www.flickr.com/people/2top/) |
| drink-09.jpg | [Soy Latte](https://www.flickr.com/photos/ilovemypit/4409220944) | [Kari Sullivan](https://www.flickr.com/people/ilovemypit/) |
| drink-10.jpg | [Lunch Negroni.](https://www.flickr.com/photos/blakewinton/15746781699) | [Blake Winton](https://www.flickr.com/people/blakewinton/) |
| drink-11.jpg | [image](https://www.flickr.com/photos/tadokoro/10465735545) | [Atsushi Tadokoro](https://www.flickr.com/people/tadokoro/) |
| drink-12.jpg | [Messy coffee](https://www.flickr.com/photos/jonolave/3395862829) | [Jon Olav Eikenes](https://www.flickr.com/people/jonolave/) |
| plush-01.jpg | [Sooty Hand Puppet](https://www.flickr.com/photos/barto/3819735) | [barto](https://www.flickr.com/people/barto/) |
| plush-02.jpg | [Untitled](https://www.flickr.com/photos/jmv/85308462) | [jmv](https://www.flickr.com/people/jmv/) |
| plush-03.jpg | [Panzon](https://www.flickr.com/photos/melkorcete/50594857) | [Manuel Cernuda](https://www.flickr.com/people/melkorcete/) |
| plush-04.jpg | [Holiday Roast](https://www.flickr.com/photos/kankan/71675223) | [Kanko\*](https://www.flickr.com/people/kankan/) |
| plush-05.jpg | [Around the house on a cold winters day](https://www.flickr.com/photos/davebloggs007/12750451425) | [Thank you for visiting my page](https://www.flickr.com/people/davebloggs007/) |
| plush-06.jpg | [Tour Paris 13](https://www.flickr.com/photos/kikoz/10075026026) | [gildas\_f](https://www.flickr.com/people/kikoz/) |
| plush-07.jpg | [Stuffed bears](https://www.flickr.com/photos/leesamlong/15677898893) | [leesamlong](https://www.flickr.com/people/leesamlong/) |
| plush-08.jpg | [PICT9460](https://www.flickr.com/photos/jasethehack/5251054704) | [Jason O&#x27;Donnell](https://www.flickr.com/people/jasethehack/) |
| plush-09.jpg | [munchies bear](https://www.flickr.com/photos/junctions/2937652281) | [Juan Tello](https://www.flickr.com/people/junctions/) |
| plush-10.jpg | [Hippo Ears](https://www.flickr.com/photos/wagnerr/1700539727) | [Rick Wagner](https://www.flickr.com/people/wagnerr/) |
| plush-11.jpg | [Sleeping Relax Bear](https://www.flickr.com/photos/geishabot/1801453504) | [Janine](https://www.flickr.com/people/geishabot/) |
| animal-01.jpg | [Salvador](https://www.flickr.com/photos/31387699@N00/364938084) | [sam.romilly](https://www.flickr.com/people/31387699@N00/) |
| animal-02.jpg | [American Kestrel (Falco sparverius)](https://www.flickr.com/photos/acryptozoo/16522339832) | [Andrew C](https://www.flickr.com/people/acryptozoo/) |
| animal-03.jpg | [Bo2](https://www.flickr.com/photos/jelo45110/14405672750) | [Jeff Love](https://www.flickr.com/people/jelo45110/) |
| animal-04.jpg | [Sax](https://www.flickr.com/photos/mdpettitt/4185207727) | [Martin Pettitt](https://www.flickr.com/people/mdpettitt/) |
| animal-05.jpg | [Black-capped Chickadee, December 29, 2006](https://www.flickr.com/photos/kevinlong/341226037) | [Kevin Long](https://www.flickr.com/people/kevinlong/) |
| animal-06.jpg | [Sad Brodie](https://www.flickr.com/photos/12714995@N03/5069508897) | [saratogajean](https://www.flickr.com/people/12714995@N03/) |
| animal-07.jpg | [dscn0371](https://www.flickr.com/photos/alan-light/221516312) | [Alan Light](https://www.flickr.com/people/alan-light/) |
| animal-08.jpg | [CARDINALS IN SQUIRRELVILLE](https://www.flickr.com/photos/huffstutterrobertl/8715141040) | [ROBERT HUFFSTUTTER](https://www.flickr.com/people/huffstutterrobertl/) |
| animal-09.jpg | [Rick 2](https://www.flickr.com/photos/28481088@N00/262758945) | [tanakawho](https://www.flickr.com/people/28481088@N00/) |
| animal-10.jpg | [march06 019](https://www.flickr.com/photos/juliegomoll/840605773) | [juliegomoll](https://www.flickr.com/people/juliegomoll/) |
| animal-11.jpg | [Great Tit](https://www.flickr.com/photos/aldenchadwick/18881427162) | [Alden Chadwick](https://www.flickr.com/people/aldenchadwick/) |
| animal-12.jpg | [belly rub here](https://www.flickr.com/photos/armydre2008/3386540668) | [frankieleon](https://www.flickr.com/people/armydre2008/) |
| flower-01.jpg | [Helleborus orientalis](https://www.flickr.com/photos/69070275@N03/13062635514) | [Els](https://www.flickr.com/people/69070275@N03/) |
| flower-02.jpg | [Chrysopsis falcata](https://www.flickr.com/photos/36215999@N08/4380597441) | [kylerossner](https://www.flickr.com/people/36215999@N08/) |
| flower-03.jpg | [Water drops on a yellow flower](https://www.flickr.com/photos/mixedmedia/3333327322) | [Syed Abdul Khaliq](https://www.flickr.com/people/mixedmedia/) |
| flower-04.jpg | [Moon Flower](https://www.flickr.com/photos/roymontgomery/14191180276) | [Roy Montgomery](https://www.flickr.com/people/roymontgomery/) |
| flower-05.jpg | [Hibiscus\_081705\_005](https://www.flickr.com/photos/cusegoyle/2217080345) | [Michael Napoleon](https://www.flickr.com/people/cusegoyle/) |
| flower-06.jpg | [Large White](https://www.flickr.com/photos/yeaki/9439659032/) | [Tobias von der Haar](https://www.flickr.com/people/yeaki/) |
| flower-07.jpg | [water lilly???](https://www.flickr.com/photos/kamoteus/2347660147) | [Kamoteus (A New Beginning)](https://www.flickr.com/people/kamoteus/) |
| flower-08.jpg | [DSC\_4749](https://www.flickr.com/photos/greenerynsy/8433388216) | [The Greenery Nursery and Garden Shop](https://www.flickr.com/people/greenerynsy/) |
| flower-09.jpg | [Bouganvilla Glabra2](https://www.flickr.com/photos/sammycrane/8783669769) | [Samuel L. Cerdá Escorihuela](https://www.flickr.com/people/sammycrane/) |
| flower-10.jpg | [For me?](https://www.flickr.com/photos/steveganz/3280134110) | [Steve Ganz](https://www.flickr.com/people/steveganz/) |
| flower-11.jpg | [Greek lily](https://www.flickr.com/photos/viatorius/5846232387) | [Tom Bech](https://www.flickr.com/people/viatorius/) |
| flower-12.jpg | [Winter colour](https://www.flickr.com/photos/kiwinz/4739984613) | [kiwinz](https://www.flickr.com/people/kiwinz/) |
| vehicle-01.jpg | [wheelroc-concavo-white-yukon-cw6-1](https://www.flickr.com/photos/concavowheels/16912182796) | [CONCAVO WHEELS](https://www.flickr.com/people/concavowheels/) |
| vehicle-02.jpg | [Sailboats from Ferry](https://www.flickr.com/photos/jantik/3417356) | [Jan Tik](https://www.flickr.com/people/jantik/) |
| vehicle-03.jpg | [P1100071](https://www.flickr.com/photos/seat850/3487526923) | [Craig Howell](https://www.flickr.com/people/seat850/) |
| vehicle-04.jpg | [EV Rally Trollstigen](https://www.flickr.com/photos/elbilforeningen/14498680842) | [Norsk Elbilforening](https://www.flickr.com/people/elbilforeningen/) |
| vehicle-05.jpg | [CIAS 2013 - Audi A7 RS7](https://www.flickr.com/photos/msvg/8513620015) | [Michael Gil](https://www.flickr.com/people/msvg/) |
| vehicle-06.jpg | [Michigan State Ferry, &quot;City of Cheboygan&quot; -- formerly Ann Arbor Railroad carferry number 4](https://www.flickr.com/photos/70251312@N00/7769365222) | [Wystan](https://www.flickr.com/people/70251312@N00/) |
| vehicle-07.jpg | [Train à Grande Vitesse](https://www.flickr.com/photos/faceme/2774613709) | [FaceMePLS](https://www.flickr.com/people/faceme/) |
| vehicle-08.jpg | [Transporte de leones](https://www.flickr.com/photos/santaolalla/14340575325) | [David Santaolalla](https://www.flickr.com/people/santaolalla/) |
| vehicle-09.jpg | [GX62 CMY (Route 56) at Imperial Arcade, Dyke Road, Brighton (2)](https://www.flickr.com/photos/pics-by-mpd/15159632122) | [Matt Davis](https://www.flickr.com/people/pics-by-mpd/) |
| vehicle-10.jpg | [Herbie, se meu fusca falasse](https://www.flickr.com/photos/marcogomes/251893891) | [Marco Gomes](https://www.flickr.com/people/marcogomes/) |
| vehicle-11.jpg | [Our dive dhow](https://www.flickr.com/photos/joi/4757421827) | [Joi Ito](https://www.flickr.com/people/joi/) |
| vehicle-12.jpg | [Nissan 200SX autocrossing](https://www.flickr.com/photos/olekvi/3477435200) | [Ole Bendik Kvisberg](https://www.flickr.com/people/olekvi/) |
| object-01.jpg | [Hasselblad 500 ELX](https://www.flickr.com/photos/andereri/13334609413) | [Anders Eriksson](https://www.flickr.com/people/andereri/) |
| object-02.jpg | [\*A new beginning\* Introducing a new member of the family](https://www.flickr.com/photos/mike9alive/1165571513) | [Michel Filion](https://www.flickr.com/people/mike9alive/) |
| object-03.jpg | [Bokeh Pink Pearls](https://www.flickr.com/photos/theresasthompson/2741012009) | [Theresa Thompson](https://www.flickr.com/people/theresasthompson/) |
| object-04.jpg | [Pink and white roses](https://www.flickr.com/photos/magentarose-uk/17116856038) | [Magenta Rose](https://www.flickr.com/people/magentarose-uk/) |
| object-05.jpg | [Raybun.......#instagram #timepass #photographer #shoot #click #byanil](https://www.flickr.com/photos/anilchudasama01/16943006542) | [Anil Chudasama](https://www.flickr.com/people/anilchudasama01/) |
| object-06.jpg | [My Watch](https://www.flickr.com/photos/35283821@N06/8310097718) | [nishantcm](https://www.flickr.com/people/35283821@N06/) |
| object-07.jpg | [IMG\_7448 copy](https://www.flickr.com/photos/mkwilliams/4575707959) | [A Continuous Lean](https://www.flickr.com/people/mkwilliams/) |
| object-08.jpg | [Lowepro CompuDaypack](https://www.flickr.com/photos/chipgriffin/2184846919) | [Chip Griffin](https://www.flickr.com/people/chipgriffin/) |
| object-09.jpg | [Seduce-218 RB](https://www.flickr.com/photos/fotosbyflick/2810192848) | [Haydn Curtis](https://www.flickr.com/people/fotosbyflick/) |
| object-10.jpg | [bessa r2a](https://www.flickr.com/photos/pukomuko/3874963177) | [Juozas Šalna](https://www.flickr.com/people/pukomuko/) |
| object-11.jpg | [MFA 3-3-13 33](https://www.flickr.com/photos/bridgeteileen/8526701537) | [Bridget Eileen](https://www.flickr.com/people/bridgeteileen/) |
| object-12.jpg | [Jackie's Pearls](https://www.flickr.com/photos/harshlight/196884152) | [HarshLight](https://www.flickr.com/people/harshlight/) |
| scene-01.jpg | [acqueduc de Roquefavour](https://www.flickr.com/photos/joselitotirados/396717461) | [tirados joselito](https://www.flickr.com/people/joselitotirados/) |
| scene-02.jpg | [Royal Exchange::City of London](https://www.flickr.com/photos/10260831@N02/2788646147) | [den99](https://www.flickr.com/people/10260831@N02/) |
| scene-03.jpg | [IMG\_2387](https://www.flickr.com/photos/tschaff/3901792462) | [Tschäff](https://www.flickr.com/people/tschaff/) |
| scene-04.jpg | [Milford Sound to Te Anau](https://www.flickr.com/photos/karlnorling/12352594893) | [karlnorling](https://www.flickr.com/people/karlnorling/) |
| scene-05.jpg | [Lenorad Harrison State Park](https://www.flickr.com/photos/39965300@N07/3877927019) | [Mike](https://www.flickr.com/people/39965300@N07/) |
| scene-06.jpg | [Teatro-Isabel-la-Catolica.jpg](https://www.flickr.com/photos/mazintosh/515053600) | [Jose Manuel mazintosh](https://www.flickr.com/people/mazintosh/) |
| scene-07.jpg | [Untitled](https://www.flickr.com/photos/javierosh/13417277183/) | [Javierosh](https://www.flickr.com/people/javierosh/) |
| scene-08.jpg | [IMG\_1797](https://www.flickr.com/photos/toastbrot81/4849782648) | [toastbrot81](https://www.flickr.com/people/toastbrot81/) |
| scene-09.jpg | [Back Side of Water](https://www.flickr.com/photos/aloha75/8111415253/) | [Sam Howzit](https://www.flickr.com/people/aloha75/) |
| scene-10.jpg | [dcp\_0023](https://www.flickr.com/photos/plamere/5242575208) | [Paul Lamere](https://www.flickr.com/people/plamere/) |
| scene-11.jpg | [D1](https://www.flickr.com/photos/fhashemi/88057611/) | [Faramarz Hashemi](https://www.flickr.com/people/fhashemi/) |
| scene-12.jpg | [Isla Salas y Gómez Lighthouse](https://www.flickr.com/photos/theterramarproject/16893852038) | [The TerraMar Project](https://www.flickr.com/people/theterramarproject/) |
| scene-13.jpg | [Hwy 12., Northern California](https://www.flickr.com/photos/angryjuliemonday/6048479592) | [AngryJulieMonday](https://www.flickr.com/people/angryjuliemonday/) |
| scene-14.jpg | [Sherborne Abbey](https://www.flickr.com/photos/reemul/8106570891) | [Iain A Wanless](https://www.flickr.com/people/reemul/) |
| scene-15.jpg | [Small Fortress, Terezin, Czech Republic](https://www.flickr.com/photos/emmanueldyan/73118165) | [Emmanuel DYAN](https://www.flickr.com/people/emmanueldyan/) |
| scene-16.jpg | [IMG\_0556](https://www.flickr.com/photos/deepsphotos/4360531973/) | [DeepBluC](https://www.flickr.com/people/deepsphotos/) |
