"use strict";

// #12에서 공정 API를 연결할 자리. 건식 산화 배치별 시연 데이터만 사용한다.
const oxidationPage = {
  title: "산화 공정",
  panel: "건식 산화 기록",
  columns: [
    {key:"furnace_temp_c", label:"확산로 온도", unit:"°C", icon:"temp", digits:0},
    {key:"oxide_thickness_nm", label:"중앙 막 두께", unit:"nm", icon:"layers"},
    {key:"nonuniformity_pct", label:"비균일도", unit:"%", changeUnit:"%p", icon:"trend"}
  ],
  // 유지 온도, 중앙 막 두께, 배치 비균일도, 예시 종합 등급.
  examples: [
    [998, 99.5, 1.1, 0], [1002, 100.3, 1.6, 0], [1007, 101.1, 1.8, 1],
    [1004, 100.0, 5.0, 2], [999, 99.6, 2.4, 1], [997, 98.9, 1.5, 0],
    [993, 99.4, 1.3, 1], [1000, 99.8, 0.9, 0], [1011, 100.0, 1.7, 2],
    [1005, 100.7, 2.1, 1], [1002, 100.4, 1.5, 0], [1000, 100.0, 1.0, 0]
  ]
};
