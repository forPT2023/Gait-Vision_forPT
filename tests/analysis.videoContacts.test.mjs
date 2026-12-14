import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../src/analysis/constants.js';
import { detectVideoContacts, isVideoContactObservation } from '../src/analysis/videoContacts.js';

const SAGITTAL = { plane: 'sagittal', canvasWidth: 1000, canvasHeight: 1000, cameraNearSide: 'left' };
const FRONTAL = { plane: 'frontal', canvasWidth: 720, canvasHeight: 1280 };
const FOOT_INDICES = [[LM.LEFT_ANKLE, LM.LEFT_HEEL], [LM.RIGHT_ANKLE, LM.RIGHT_HEEL]];

function poses({ hipX, hipY, torsoSize, feet, timestamp }) {
  const landmarks = Array(33).fill(null);
  const point = (x, y) => ({ x, y, visibility: 0.95, presence: 0.95 });
  landmarks[LM.LEFT_HIP] = point(hipX + 0.03, hipY);
  landmarks[LM.RIGHT_HIP] = point(hipX - 0.03, hipY);
  landmarks[LM.LEFT_SHOULDER] = point(hipX + 0.04, hipY - torsoSize);
  landmarks[LM.RIGHT_SHOULDER] = point(hipX - 0.04, hipY - torsoSize);
  feet.forEach(({ x, y }, side) => {
    const [ankle, heel] = FOOT_INDICES[side];
    landmarks[ankle] = point(x, y - 0.026);
    landmarks[heel] = point(x, y);
  });
  return { timestamp, landmarks };
}

function sagittalFrame(timestamp, { moving = true, swapFarSwing = false, mirror = false } = {}) {
  const direction = mirror ? -1 : 1;
  const bodyX = time => (mirror ? 0.85 : 0.15) + direction * (moving ? time : 0) * 0.00017;
  const feet = [500, 1000].map((offset, side) => {
    const strike = Math.floor((timestamp - offset) / 1000) * 1000 + offset;
    const phase = timestamp - strike;
    const progression = Math.max(0, (phase - 550) / 450);
    const swing = progression ** 2 * (2 - progression);
    const x = bodyX(strike + (moving ? swing * 1000 : 0)) + direction * 0.07;
    const y = (side === 0 ? 0.846 : 0.819) + 0.035 * (x - 0.4) - (moving ? 0.07 * Math.sin(progression * Math.PI) : 0);
    return { x, y };
  });
  if (swapFarSwing && timestamp % 1000 >= 875) feet.reverse();
  return poses({ hipX: bodyX(timestamp), hipY: 0.53, torsoSize: 0.18, feet, timestamp });
}

const APPROACH_PLANTS = [
  [525, 'left'], [1075, 'right'], [1550, 'left'],
  [2100, 'right'], [2525, 'left'], [3050, 'right']
];

function frontalFrame(timestamp, { moving = true, plants = APPROACH_PLANTS } = {}) {
  const walkTime = moving ? Math.max(0, timestamp - 200) : 0;
  const groundY = time => 0.65 + 0.000075 * Math.max(0, time - 200);
  const feet = ['left', 'right'].map((side, index) => {
    const positions = moving ? plants.filter(plant => plant[1] === side).map(plant => plant[0]) : [];
    const last = positions.findLast(time => time <= timestamp) ?? 0;
    const next = positions.find(time => time > timestamp);
    const swingMs = Math.min(440, (next - last) * 0.43);
    const progress = Number.isFinite(next) ? Math.max(0, 1 - (next - timestamp) / swingMs) : 0;
    // Each foot stays in the same image position when planted. In swing it
    // lifts off the ground and advances to a different projection.
    const y = groundY(last) + (groundY(next ?? last) - groundY(last)) * progress - 0.035 * Math.sin(Math.PI * progress);
    return { x: index === 0 ? 0.55 : 0.45, y };
  });
  return poses({
    hipX: 0.5, hipY: 0.53, torsoSize: 0.17 + walkTime * 0.000032, feet, timestamp
  });
}

const RECEDING_PLANTS = [
  [625, 'right'], [1200, 'left'], [1675, 'right'],
  [2225, 'left'], [2675, 'right'], [3200, 'left']
];

function recedingFrame(timestamp, laneOffset = 0) {
  const progress = Math.max(0, timestamp - 200);
  const torsoSize = 0.245 - 0.000037 * progress;
  const footprint = (time, side) => {
    const distance = Math.max(0, time - 200);
    const sign = side === 'left' ? -1 : 1;
    return {
      x: 0.50 + sign * (0.066 - 0.000010 * distance),
      y: 0.88 - 0.000060 * distance - sign * laneOffset
    };
  };
  const feet = ['left', 'right'].map(side => {
    const placements = RECEDING_PLANTS.filter(([, foot]) => side === foot).map(([time]) => time);
    const previous = placements.findLast(time => time <= timestamp) ?? 0;
    const next = placements.find(time => time > timestamp) ?? previous;
    const duration = Math.min(325, (next - previous) * 0.42);
    const phase = duration > 0 ? Math.max(0, 1 - (next - timestamp) / duration) : 0;
    const lift = Math.sin(Math.PI * phase);
    const from = footprint(previous, side);
    const to = footprint(next, side);
    return {
      x: from.x + (to.x - from.x) * phase,
      y: from.y + (to.y - from.y) * phase - 0.025 * lift,
      toeDrop: 0.030 * Math.min(1, phase / 0.20, (1 - phase) / 0.13)
    };
  });
  const frame = poses({ hipX: 0.50, hipY: 0.58 - 0.000021 * progress, torsoSize, feet, timestamp });
  feet.forEach((foot, index) => {
    const toe = index === 0 ? LM.LEFT_FOOT_INDEX : LM.RIGHT_FOOT_INDEX;
    frame.landmarks[toe] = { x: foot.x, y: foot.y - 0.011 + foot.toeDrop, visibility: 0.95 };
  });
  return frame;
}

function samples(makeFrame, { begin = 0, end = 3900, samplingMs = 25 } = {}) {
  const frames = [];
  for (let i = begin; i <= end; i += samplingMs) frames.push(makeFrame(i));
  return frames;
}

function assertContacts(events, expected, toleranceMs) {
  assert.deepEqual(events.map(({ type }) => type.replace('_heel_strike', '')), expected.map(([side]) => side));
  for (const [i, event] of events.entries()) {
    assert.ok(Math.abs(event.timestamp - expected[i][1]) <= toleranceMs,
      `Expected ${event.type} near ${expected[i][1]} ms, got ${event.timestamp}`);
  }
}

test('estimates sagittal contacts in either direction without changing anatomical sides', () => {
  const expected = [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ];
  for (const mirror of [false, true]) {
    const frames = samples(time => sagittalFrame(time, { mirror }));
    assertContacts(detectVideoContacts(frames, SAGITTAL), expected, 90);
  }
});

test('the foreground/background ground tracks recover side when a sagittal foot is briefly relabeled', () => {
  const frames = samples(time => sagittalFrame(time, { swapFarSwing: true }));
  assertContacts(detectVideoContacts(frames, SAGITTAL), [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ], 90);
});

test('ground tracks use original observations to survive a prolonged ankle relabeling', () => {
  const frames = samples(time => {
    const frame = sagittalFrame(time);
    const relabeled = time >= 1875 && time <= 3100;
    if (relabeled) {
      for (const [left, right] of [[LM.LEFT_HEEL, LM.RIGHT_HEEL], [LM.LEFT_ANKLE, LM.RIGHT_ANKLE]]) {
        [frame.landmarks[left], frame.landmarks[right]] = [frame.landmarks[right], frame.landmarks[left]];
      }
    }
    return {
      ...frame, reliability: { left: true, right: true, orientation: relabeled ? 'swapped' : 'original' }
    };
  });
  assertContacts(detectVideoContacts(frames, SAGITTAL), [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ], 90);
  assert.deepEqual(detectVideoContacts(frames, { ...SAGITTAL, cameraNearSide: 'right' }), []);
});

test('overlapping projected footprints do not vote against otherwise supported sagittal ground lanes', () => {
  const frames = samples(time => {
    const frame = sagittalFrame(time);
    const overlap = time >= 125 && time < 375;
    const rightClearlyTracked = (time >= 2075 && time <= 2200) || (time >= 3100 && time <= 3175);
    const relabeled = time >= 3450 && time <= 3825;
    for (const [left, right] of [[LM.LEFT_HEEL, LM.RIGHT_HEEL], [LM.LEFT_ANKLE, LM.RIGHT_ANKLE]]) {
      if (overlap) {
        const foot = frame.landmarks[right];
        frame.landmarks[right] = { ...foot, y: foot.y + 0.019 };
      }
      if (relabeled) {
        [frame.landmarks[left], frame.landmarks[right]] = [frame.landmarks[right], frame.landmarks[left]];
      }
    }
    return {
      ...frame,
      reliability: {
        left: true, right: overlap || rightClearlyTracked || relabeled,
        orientation: relabeled ? 'swapped' : 'original'
      }
    };
  });
  assertContacts(detectVideoContacts(frames, SAGITTAL), [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ], 90);
  assert.deepEqual(detectVideoContacts(frames, { ...SAGITTAL, cameraNearSide: 'right' }), []);
});

test('the continuous support footprint resolves a foot that first projects between the two ground tracks', () => {
  const frames = samples(time => {
    const frame = sagittalFrame(time);
    const relabeled = time >= 1450 && time <= 1825;
    if (relabeled) {
      const settle = Math.min(1, Math.max(0, (time - 1540) / 130));
      for (const [left, right] of [[LM.LEFT_HEEL, LM.RIGHT_HEEL], [LM.LEFT_ANKLE, LM.RIGHT_ANKLE]]) {
        const near = frame.landmarks[left];
        frame.landmarks[left] = frame.landmarks[right];
        frame.landmarks[right] = { ...near, y: near.y - 0.017 * (1 - settle) };
      }
    }
    return {
      ...frame, reliability: { left: true, right: true, orientation: relabeled ? 'swapped' : 'original' }
    };
  });
  assertContacts(detectVideoContacts(frames, SAGITTAL), [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ], 90);

  const disconnected = frames.map(frame => {
    if (frame.timestamp < 1575 || frame.timestamp > 1700) return frame;
    const landmarks = frame.landmarks.slice();
    for (const index of FOOT_INDICES.flat()) landmarks[index] = { ...landmarks[index], x: landmarks[index].x + 0.10 };
    return { ...frame, landmarks };
  });
  assert.ok(!detectVideoContacts(disconnected, SAGITTAL).some(event => Math.abs(event.timestamp - 1500) <= 50));
});

test('sagittal peaks at the range end require two following observations spanning the start of support', () => {
  const earlier = [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000], ['left', 2500], ['right', 3000]
  ];
  const frameWithFastRetreat = time => {
    const frame = sagittalFrame(time);
    // Advance the pelvis past the final planted shoe quickly enough that a
    // single next observation already has a strong apparent retreat.
    const extraProgress = Math.min(0.04, Math.max(0, time - 3500) * 0.00104);
    for (const index of [LM.LEFT_HIP, LM.RIGHT_HIP, LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER]) {
      frame.landmarks[index] = { ...frame.landmarks[index], x: frame.landmarks[index].x + extraProgress };
    }
    return frame;
  };
  for (const end of [3525, 3550]) {
    assertContacts(detectVideoContacts(samples(frameWithFastRetreat, { end }), SAGITTAL), earlier, 90);
  }
  assertContacts(detectVideoContacts(
    [...samples(frameWithFastRetreat, { end: 3500 }), frameWithFastRetreat(3575)], SAGITTAL
  ), earlier, 90);

  const completed = samples(frameWithFastRetreat, { end: 3575 });
  assertContacts(detectVideoContacts(completed, SAGITTAL), [...earlier, ['left', 3500]], 90);
  const interrupted = completed.map(frame => frame.timestamp === 3525
    ? { ...frame, contactUsable: false } : frame);
  assertContacts(detectVideoContacts(interrupted, SAGITTAL), earlier, 90);
});

test('frontal contacts follow support transitions as a person approaches the camera', () => {
  const frames = samples(frontalFrame, { end: 3250 }).map(frame => ({
    ...frame, mpTimestamp: frame.timestamp + 90000
  }));
  assertContacts(detectVideoContacts(frames, FRONTAL),
    APPROACH_PLANTS.map(([time, side]) => [side, time + 90000]), 50);
  const originalTimes = new Set(frames.map(frame => frame.mpTimestamp));
  assert.ok(detectVideoContacts(frames, FRONTAL).every(event => originalTimes.has(event.timestamp)));
});

test('approaching gait excludes a short terminal candidate when the shoe runs out of follow-up at the image edge', () => {
  const makeFrame = time => {
    const frame = frontalFrame(time);
    frame.timestamp = time <= 2525 ? time : Math.round(2525 + (time - 2525) * .6);
    frame.landmarks[LM.RIGHT_FOOT_INDEX] = { ...frame.landmarks[LM.RIGHT_HEEL], y: .985 };
    return frame;
  };
  const complete = detectVideoContacts(samples(makeFrame, { end: 3250 }), FRONTAL);
  assert.equal(complete.length, 6);
  const clipped = detectVideoContacts(samples(makeFrame, { end: 3175 }), FRONTAL);
  assert.deepEqual(clipped, complete.slice(0, -1));
});

test('local foot settling detects a frontal contact when a prior swing shares the same lead phase', () => {
  const firstFootPositions = [
    [[0, 0.684], [250, 0.661], [400, 0.635], [525, 0.674375], [550, 0.674375]],
    [[0, 0.682], [250, 0.659], [400, 0.634], [500, 0.650], [550, 0.650]]
  ];
  const frames = samples(time => {
    const frame = frontalFrame(time);
    if (time >= 550) return frame;
    // An earlier roll and lift are part of the same relative separation phase.
    // The heel Y at contact is higher than at the start of that phase, but it
    // still approaches and settles after the swing.
    FOOT_INDICES.forEach(([ankle, heel], side) => {
      const positions = firstFootPositions[side];
      const next = positions.findIndex(([at]) => at > time);
      const [fromTime, fromY] = positions[next - 1];
      const [toTime, toY] = positions[next];
      const y = fromY + (toY - fromY) * (time - fromTime) / (toTime - fromTime);
      frame.landmarks[heel].y = y;
      frame.landmarks[ankle].y = y - 0.026;
    });
    return frame;
  }, { end: 3250 });
  assertContacts(detectVideoContacts(frames, FRONTAL),
    APPROACH_PLANTS.map(([time, side]) => [side, time]), 50);
});

test('retimes a supported frontal contact only when the opposite foot spikes and later support is stable', () => {
  const leftHeelMotion = [[300, 0.620], [425, 0.650], [500, 0.660], [550, 0.660], [600, 0.671], [850, 0.671]];
  const contacts = spikeTimes => detectVideoContacts(samples(time => {
    const frame = frontalFrame(time);
    if (time >= 300 && time < 850) {
      const next = leftHeelMotion.findIndex(([at]) => at > time);
      const [start, fromY] = leftHeelMotion[next - 1];
      const [end, toY] = leftHeelMotion[next];
      const y = fromY + (toY - fromY) * (time - start) / (end - start);
      frame.landmarks[LM.LEFT_HEEL].y = y;
      frame.landmarks[LM.LEFT_ANKLE].y = y - 0.026;
    }
    if (spikeTimes.includes(time)) {
      for (const index of FOOT_INDICES[1]) frame.landmarks[index].y -= 0.04;
    }
    return frame;
  }, { end: 3250 }), FRONTAL);
  const ordinary = contacts([]);
  const shifted = contacts([500]);
  const bothUnstable = contacts([500, 600]);
  assert.deepEqual(ordinary[0], { type: 'left_heel_strike', timestamp: 500 });
  assert.deepEqual(shifted[0], { type: 'left_heel_strike', timestamp: 600 });
  assert.deepEqual(shifted.slice(1), ordinary.slice(1));
  assert.deepEqual(bothUnstable, ordinary);
});

test('a visible but vertically inverted torso is not a frontal walking observation', () => {
  const frames = samples(time => {
    const frame = frontalFrame(time);
    for (const index of [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER]) {
      frame.landmarks[index].y = 1.06 - frame.landmarks[index].y;
    }
    return frame;
  }, { end: 3250 });
  assert.equal(isVideoContactObservation(frames[0], 'frontal'), false);
  assert.deepEqual(detectVideoContacts(frames, FRONTAL), []);
});

test('rear contacts distinguish a toe-down swing pause from support across projected foot lanes', () => {
  const expected = RECEDING_PLANTS.map(([time, side]) => [side, time]);
  for (const laneOffset of [-0.012, 0, 0.013]) {
    const frames = samples(time => recedingFrame(time, laneOffset), { end: 3500 });
    assertContacts(detectVideoContacts(frames, FRONTAL), expected, 25);
  }
});

test('rear contact estimates withhold foot pauses when a toe-down pose persists', () => {
  const toeDown = samples(time => {
    const frame = recedingFrame(time);
    for (const [heel, toe] of [[LM.LEFT_HEEL, LM.LEFT_FOOT_INDEX], [LM.RIGHT_HEEL, LM.RIGHT_FOOT_INDEX]]) {
      frame.landmarks[toe].y = frame.landmarks[heel].y + 0.025;
    }
    return frame;
  }, { end: 3500 });
  assert.deepEqual(detectVideoContacts(toeDown, FRONTAL), []);
});

test('rear contacts require a visible forefoot through support', () => {
  const earlier = RECEDING_PLANTS.slice(0, -1).map(([time, side]) => [side, time]);
  const clipped = samples(recedingFrame, { end: 3250 });
  assertContacts(detectVideoContacts(clipped, FRONTAL), earlier, 25);

  const obscured = samples(time => {
    const frame = recedingFrame(time);
    if (time >= 3175 && time <= 3325) frame.landmarks[LM.LEFT_FOOT_INDEX].visibility = 0.3;
    return frame;
  }, { end: 3500 });
  assertContacts(detectVideoContacts(obscured, FRONTAL), earlier, 25);
});

test('rear detection withholds short runs that do not corroborate successive alternating support', () => {
  const shortRun = samples(recedingFrame, { end: 1900 });
  assert.deepEqual(detectVideoContacts(shortRun, FRONTAL), []);
});

test('zoom and roll of a standing subject do not provide rear walking evidence', () => {
  const aspect = FRONTAL.canvasWidth / FRONTAL.canvasHeight;
  const frames = samples(time => {
    const pose = recedingFrame(0);
    for (const point of [LM.LEFT_HEEL, LM.LEFT_ANKLE, LM.LEFT_FOOT_INDEX]) pose.landmarks[point].x = 0.414;
    for (const point of [LM.RIGHT_HEEL, LM.RIGHT_ANKLE, LM.RIGHT_FOOT_INDEX]) pose.landmarks[point].x = 0.586;
    const angle = 8 * Math.PI / 180 * Math.sin(2 * Math.PI * time / 1000);
    const scale = 1 - time * 0.00004;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const landmarks = pose.landmarks.map(point => {
      if (!point) return null;
      const x = (point.x - 0.5) * aspect;
      const y = point.y - 0.5;
      return {
        ...point,
        x: 0.5 + scale * (x * cosine - y * sine) / aspect,
        y: 0.5 + scale * (x * sine + y * cosine)
      };
    });
    return { timestamp: time, landmarks };
  }, { end: 3600 });
  assert.deepEqual(detectVideoContacts(frames, FRONTAL), []);
});

test('a clipped frontal step needs a settled foot before it is counted', () => {
  const earlier = APPROACH_PLANTS.slice(0, -1).map(([time, side]) => [side, time]);
  const last = APPROACH_PLANTS.at(-1)[0];
  for (const end of [last - 50, last]) {
    assertContacts(detectVideoContacts(samples(frontalFrame, { end }), FRONTAL), earlier, 50);
  }
  const completed = detectVideoContacts(samples(frontalFrame, { end: last + 150 }), FRONTAL);
  const longer = detectVideoContacts(samples(frontalFrame, { end: last + 325 }), FRONTAL);
  assertContacts(completed, APPROACH_PLANTS.map(([time, side]) => [side, time]), 50);
  assert.deepEqual(longer, completed);
});

test('frontal contact timestamps follow irregular fast and slow observed placement', () => {
  for (const times of [[650, 1000, 1375, 1700, 2075], [650, 1325, 2075, 2750, 3425]]) {
    const plants = times.map((time, index) => [time, index % 2 ? 'right' : 'left']);
    const frames = samples(time => frontalFrame(time, { plants }), { end: times.at(-1) + 175 });
    assertContacts(detectVideoContacts(frames, FRONTAL), plants.map(([time, side]) => [side, time]), 50);
  }
});

test('a stance, camera pan of a stance, and sparse samples do not produce automatic contacts', () => {
  for (const [makeFrame, options] of [[sagittalFrame, SAGITTAL], [frontalFrame, FRONTAL]]) {
    const staticFrames = samples(time => makeFrame(time, { moving: false }));
    assert.deepEqual(detectVideoContacts(staticFrames, options), []);
    const panningFrames = staticFrames.map(frame => ({
      ...frame,
      landmarks: frame.landmarks.map(point => point ? { ...point, x: point.x + 0.0001 * frame.timestamp } : null)
    }));
    assert.deepEqual(detectVideoContacts(panningFrames, options), []);
    for (const samplingMs of [67, 100]) {
      const sparse = samples(makeFrame, { samplingMs });
      assert.deepEqual(detectVideoContacts(sparse, options), []);
    }
    const resampled = samples(makeFrame);
    assert.deepEqual(detectVideoContacts(resampled, { ...options, sourceFps: 15 }), []);
  }
});

test('a rejected or missing sample splits the observations supporting a candidate', () => {
  const approach = time => {
    const frame = frontalFrame(time);
    frame.landmarks[LM.LEFT_SHOULDER].y -= 0.000035 * Math.max(0, time - 400);
    frame.landmarks[LM.RIGHT_SHOULDER].y -= 0.000035 * Math.max(0, time - 400);
    return frame;
  };
  const frames = samples(approach, { begin: 250, end: 950 });
  assertContacts(detectVideoContacts(frames, FRONTAL), [['left', 525]], 50);
  assert.deepEqual(detectVideoContacts(frames.map(frame => frame.timestamp === 525
    ? { ...frame, observation: { contactUsable: false } } : frame), FRONTAL), []);

  const withoutCoverage = [
    ...samples(approach, { begin: 375, end: 475 }),
    ...samples(approach, { begin: 750, end: 800 })
  ];
  assert.deepEqual(detectVideoContacts(withoutCoverage, FRONTAL), []);
});

test('contact sampling requires legs and torso inside the image with usable landmarks', () => {
  const frame = frontalFrame(750);
  assert.equal(isVideoContactObservation(frame), true);
  const landmarks = frame.landmarks.slice();
  landmarks[LM.RIGHT_HEEL] = { ...landmarks[LM.RIGHT_HEEL], y: 1.1 };
  assert.equal(isVideoContactObservation({ ...frame, landmarks }), false);
  landmarks[LM.RIGHT_HEEL] = { ...frame.landmarks[LM.RIGHT_HEEL], presence: 0.2 };
  assert.equal(isVideoContactObservation({ ...frame, landmarks }), false);
  assert.equal(isVideoContactObservation({ ...frame, contactUsable: false }), false);
});

test('sagittal fallback does not assign an anatomically uncertain landmark track', () => {
  const frames = samples(sagittalFrame).map(frame => ({
    ...frame, reliability: { left: false, right: true }
  }));
  const events = detectVideoContacts(frames, { ...SAGITTAL, cameraNearSide: null });
  assertContacts(events, [['right', 1000], ['right', 2000], ['right', 3000]], 90);
});

test('unavailable ground calibration preserves fallback to reliable corrected foot tracks', () => {
  const frames = samples(sagittalFrame).map(frame => ({
    ...frame,
    reliability: { left: true, right: true, orientation: 'swapped', proximalSwapped: true, distalSwapped: true }
  }));
  assertContacts(detectVideoContacts(frames, SAGITTAL), [
    ['left', 500], ['right', 1000], ['left', 1500], ['right', 2000],
    ['left', 2500], ['right', 3000], ['left', 3500]
  ], 90);
});
