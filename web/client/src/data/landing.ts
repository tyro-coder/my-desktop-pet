export type Species = 'cat' | 'dog';

export type ShowcaseAction = {
  code: string;
  actionId: string;
  name: string;
  trigger: string;
  triggerLabel: string;
  desc: string;
  video: string;
  poster: string;
  tint: 'peach' | 'sage' | 'butter';
};

export const heroClips = {
  stage: { video: '/demo/cat-roll.webm', poster: '/demo/cat-roll.png' },
  side: { video: '/demo/dog-nest.webm', poster: '/demo/dog-nest.png' },
};

export const showcaseActions: Record<Species, ShowcaseAction[]> = {
  cat: [
    {
      code: '01',
      actionId: 'idle_day_nest',
      name: '玩球',
      trigger: 'idle',
      triggerLabel: '默认常驻',
      desc: '一只小球，一只拨来拨去的猫。没人打扰时，它就这样安静地陪着你。',
      video: '/demo/cat-nest.webm',
      poster: '/demo/cat-nest.png',
      tint: 'peach',
    },
    {
      code: '02',
      actionId: 'click_roll_belly',
      name: '露肚皮',
      trigger: 'singleClick',
      triggerLabel: '单击互动',
      desc: '点它一下，四脚朝天躺在桌上蹬来蹬去。这是猫猫能给出的最高信任。',
      video: '/demo/cat-roll.webm',
      poster: '/demo/cat-roll.png',
      tint: 'sage',
    },
    {
      code: '03',
      actionId: 'meal_time',
      name: '吃东西',
      trigger: 'lunch',
      triggerLabel: '午餐时间',
      desc: '午饭时间一到，就低头凑近食盆认真干饭，比闹钟还让人惦记。',
      video: '/demo/cat-meal.webm',
      poster: '/demo/cat-meal.png',
      tint: 'butter',
    },
  ],
  dog: [
    {
      code: '01',
      actionId: 'idle_day_nest',
      name: '玩球',
      trigger: 'idle',
      triggerLabel: '默认常驻',
      desc: '尾巴摇成小风扇，追着彩球在桌面上来回跑。作为常驻动作，也要有精神。',
      video: '/demo/dog-nest.webm',
      poster: '/demo/dog-nest.png',
      tint: 'peach',
    },
    {
      code: '02',
      actionId: 'click_roll_belly',
      name: '露肚皮',
      trigger: 'singleClick',
      triggerLabel: '单击互动',
      desc: '点它一下，整只狗仰面躺平，四只爪子在空中欢快地踩踏。开心得毫不保留。',
      video: '/demo/dog-roll.webm',
      poster: '/demo/dog-roll.png',
      tint: 'sage',
    },
    {
      code: '03',
      actionId: 'meal_time',
      name: '吃东西',
      trigger: 'lunch',
      triggerLabel: '午餐时间',
      desc: '食盆一放，脑袋就埋进去了。到了饭点，它比谁都准时。',
      video: '/demo/dog-meal.webm',
      poster: '/demo/dog-meal.png',
      tint: 'butter',
    },
  ],
};

export const speciesMeta: Record<Species, { label: string; latin: string; photo: string }> = {
  cat: { label: '猫', latin: 'CAT', photo: '/demo/cat-source.jpg' },
  dog: { label: '狗', latin: 'DOG', photo: '/demo/dog-source.jpg' },
};

export const tickerItems = [
  { label: '久坐提醒', trigger: 'sedentary' },
  { label: '喝水提醒', trigger: 'water' },
  { label: '午餐时间', trigger: 'lunch' },
  { label: '下班提醒', trigger: 'offWork' },
  { label: '单击互动', trigger: 'singleClick' },
  { label: '开机唤醒', trigger: 'wake' },
];
