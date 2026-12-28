import React, { useMemo } from 'react';
import { View, StyleSheet } from 'react-native';
import QRCode from 'qrcode';
import Svg, { Rect } from 'react-native-svg';

interface Props {
  value: string;
  size?: number;
}

export function QrCodeView({ value, size = 196 }: Props) {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(value || 'http://127.0.0.1:3456', {
        errorCorrectionLevel: 'M',
      });
      return {
        count: qr.modules.size,
        data: qr.modules.data,
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) {
    return <View style={[styles.frame, { width: size, height: size }]} />;
  }

  const margin = 2;
  const total = matrix.count + margin * 2;
  const cell = size / total;
  const rects: React.ReactNode[] = [];

  for (let r = 0; r < matrix.count; r++) {
    for (let c = 0; c < matrix.count; c++) {
      if (matrix.data[r * matrix.count + c]) {
        rects.push(
          <Rect
            key={`${r}-${c}`}
            x={(c + margin) * cell}
            y={(r + margin) * cell}
            width={cell + 0.25}
            height={cell + 0.25}
            fill="#141A17"
          />
        );
      }
    }
  }

  return (
    <View style={[styles.frame, { width: size + 16, height: size + 16 }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Rect x={0} y={0} width={size} height={size} fill="#FFFFFF" />
        {rects}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#DDE3DB',
  },
});
