/** Number format codes, one a line, that both XLSX formatters must show alike. */
export const NUMBER_FORMAT_CODES = String.raw`
0
0.0
0.00
0.###
#.##
#,##0
#,##0.00
#,##0,
#,##0.0,,
#,##0,"천"
0,
?0.??
000
0000000
0%
0.0%
0.00%%
%0
0.00E+00
0.0E+0
##0.0E+0
##0.00E-00
#E+0
0E+000
???0.0#E+0
# ?/?
# ??/??
# ???/???
?/?
0 0/16
# ?/8
# ??/100
0"개"
"총 "0"개"
000-0000-0000
000000"-"0000000
(###) ###-####
00-00
?-?
#-#
0"a"0"b"0
General
General"개"
"약 "General
@
0;(0)
0;-0;"영"
0;-0;;@
;;;
;;;@
0;;
[Red]0;[Blue]-0;[Green]0
[Color10]0.0;[Color3](0.0)
[<100]0"소";[<1000]0"중";0"대"
[>0]"▲"0;[<0]"▼"0;0
[>=100]0.0;0
[=0]"-";0
[<>5]0;"오"
[<-10]"낮음"0;0
[>100][Red]0;0
_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)
_-"₩"* #,##0_-;-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-
* 0
0* 
*-0*x
[$₩-412]#,##0
[$$-409]#,##0.00
[$€-2] #,##0.00
#,##0.00 [$€-407]
[$USD] 0
[DBNum1]General
[DBNum1]
[DBNum1]G/標準
[DBNum1]0
[DBNum1]#,##0.00
[DBNum1][$-411]yyyy"年"m"月"d"日"
\-0\+
\#0
0\ 0
0.0.0
0..0
.0
.##
#
?
0 "x" #
"0"
""
-
"text only"
(0)
-0
+0;-0
0.00_);(0.00)
0/0
0 / 0
0.0/0
0*
0_
0\
"abc
0"abc
yyyy-mm-dd
yy/m/d
yyyy
yyy
y
m
mm
mmm
mmmm
mmmmm
d
dd
ddd
dddd
ddddd
aaa
aaaa
aaaaa
a
h
hh
h:mm
h:mm:ss
hh:mm:ss.0
h:mm:ss.00
h:mm:ss.000
h:mm:ss.0000
mm:ss
mm:ss.0
ss
ss.00
s.0
[h]
[h]:mm
[hh]:mm:ss
[h]:mm:ss.00
[m]
[mm]:ss
[s]
[ss].0
[ssss]
[h]"시간" m"분"
d [h]
h AM/PM
hh:mm am/pm
h:mm A/P
h a/p
AM/PM
오전/오후 h:mm
h:mm 오전/오후
[$-412]AM/PM h:mm
[$-ko-KR]AM/PM h:mm:ss
[$-0412]h:mm AM/PM
[$-412]h:mm am/pm
[$-F400]h:mm:ss AM/PM
[$-F800]dddd, mmmm dd, yyyy
yyyy"년" m"월" d"일" aaaa
m/d/yy h:mm
m"분"
h"h"m"m"
m:s
e
ee
eeee
eeeee
e/m/d
g
gg
ggg
gggg
ge.m.d
gge"年"m"月"d"日"
ggge"年"m"月"d"日"
[$-411]ggge"年"m"月"d"日"
[$-411]e
[$-ja-JP]gge.mm.dd
[$-411]aaaa
[$-411]aaa
[$-411]dddd
[$-804]aaaa
[$-804]yyyy"年"m"月"d"日"aaa
[$-zh-TW]aaa mmmm
[$-409]d-mmm-yy
[$-en-US]mmmm
[$-zz]mmmm
[$-FC19]d mmmm yyyy
[$-419]d mmmm yyyy
[$-FC22]d mmm
[$-de-DE]dddd d mmmm
[$-de-AT]mmmm
[$-fr]mmmm
[$-pt-PT]ddd mmm
[$-1010000]yyyy
[$-1070000]dddd
yyyy;@
yyyy;"neg"
[>40000]yyyy;0.0
[Red]yyyy
_(yyyy_)
yyyy* 
0"y"
"m"0
\d0
General yyyy
E+0
0e+0
e+0
r0
N
qwe
Rs. 0
0 kg
0.0 "°C"
00:00
00":"00
0h
h0
#,##0.00;[Red]-#,##0.00;0.00
# "만"
#,###
#,#
0,0
0,0.0
,0
0,,
0.0,
0,.0
$#,##0_);[Red]($#,##0)
#,##0" "
0.0%;-0.0%;0%
yyyy\-mm\-dd\ hh:mm
dd/mm/yyyy;@
[Black]0
[cyan]0
[COLOR57]0
[color0]0
`
  .split("\n")
  .slice(1, -1);
