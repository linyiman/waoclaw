import React, { useState } from 'react';
import Modal from './common/Modal';
import { XMarkIcon } from '@heroicons/react/24/outline';
import UploadIcon from './icons/UploadIcon';

interface ComplaintsFeedbackProps {
  isOpen: boolean;
  onClose: () => void;
}

const ComplaintsFeedback: React.FC<ComplaintsFeedbackProps> = ({ isOpen, onClose }) => {
  const [feedback, setFeedback] = useState('');
  const [allowLogs, setAllowLogs] = useState(true);
  const maxLength = 1000;

  const handleSubmit = () => {
    if (!feedback.trim()) return;
    console.log('Feedback submitted:', feedback);
    console.log('Allow logs:', allowLogs);
    onClose();
    setFeedback('');
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose}>
      <div className="w-full max-w-lg mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden">
        <div className="relative flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">问题反馈</h2>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            aria-label="关闭"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="relative px-5 py-4">
          <div className='flex justify-between  items-center'>
            <h3 className="text-xl font-semibold text-foreground mb-4">
              帮助 QClaw 变得更好 ❤️
            </h3>
            <img
              src="/ask_mask.png"
              alt="Lobster mascot"
              className=" h-20 w-20 object-contain"
            />
          </div>
          <div className="relative">

            <textarea
              value={feedback}
              onChange={(e) => setFeedback(e.target.value.slice(0, maxLength))}
              placeholder="请描述您遇到的问题或建议..."
              className="w-full h-36 px-4 py-3 bg-surface-raised rounded-xl border border-border resize-none focus:outline-none focus:border-primary transition-colors text-foreground placeholder:text-secondary"
              maxLength={maxLength}
            />
            <div className="text-right text-xs text-secondary mt-1 px-1">
              {feedback.length}/{maxLength}
            </div>
          </div>

          <div className="flex items-center justify-between mt-4">
            <button
              type="button"
              className="inline-flex items-center gap-2 px-4 py-2 bg-surface-raised rounded-lg text-sm font-medium text-secondary hover:bg-surface transition-colors"
            >
              <UploadIcon className="h-4 w-4" />
              上传截图 / 录屏
            </button>
            <button
              type="button"
              className="text-sm font-medium text-primary hover:text-primary/80 transition-colors"
            >
              快速截屏
            </button>
          </div>
        </div>

        <div className="px-5 py-4 border-t border-border">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowLogs}
                onChange={(e) => setAllowLogs(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 dark:border-gray-600 accent-primary cursor-pointer"
              />
              <span className="text-sm text-secondary">
                允许上传日志帮助定位问题（日志全程加密传输）
              </span>
            </label>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!feedback.trim()}
              className={`px-6 py-2 rounded-lg text-sm font-medium transition-colors ${feedback.trim()
                  ? 'bg-primary text-white hover:bg-primary/90'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed'
                }`}
            >
              提交反馈
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default ComplaintsFeedback;
