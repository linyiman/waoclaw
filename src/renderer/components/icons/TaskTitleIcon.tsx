import React from 'react';

/**
 * BrainIcon - 记忆图标，灯泡与闪电组合（Memory icon）
 */
const TaskTitleIcon: React.FC<{ className?: string }> = ({ className }) => {
  return (
    <svg fill="currentColor" className={className} viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="5994" width="200" height="200"><path d="M512 64a448 448 0 0 1 7.424 896A7.36 7.36 0 0 1 512 952.576v-83.712c0-1.664 1.088-4.928 4.288-4.928l4.48-0.128A352 352 0 1 0 160.128 506.24c0 3.2-2.688 5.824-5.888 5.824H72.96c-6.784 0-8.448-3.84-8.832-6.784v-1.6A448 448 0 0 1 512 64zM220.16 576.704a32 32 0 0 1 18.048 5.504l234.368 159.36a32 32 0 0 1 0 52.928l-234.368 159.296a32 32 0 0 1-49.984-26.496V608.704a32 32 0 0 1 32-32zM512 296a16 16 0 0 1 16 16v204.032h204.032a16 16 0 0 1 16 16v64a16 16 0 0 1-16 16H448a16 16 0 0 1-16-16V312a16 16 0 0 1 16-16h64z"></path></svg>
  );
};

export default TaskTitleIcon;
